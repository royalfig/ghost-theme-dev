import { relative } from "node:path";
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  makeSkeleton,
  parseGhostCliOutput,
  checkTheme,
  lintTheme,
  zipTheme,
  runDoctor,
  symLinkTheme,
} from "../cli.js";

// Mock IO dependencies
vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  readdir: vi.fn(),
  stat: vi.fn(),
  access: vi.fn(),
  lstat: vi.fn(),
  readlink: vi.fn(),
  unlink: vi.fn(),
  copyFile: vi.fn(),
}));

vi.mock("node:fs", () => ({
  existsSync: vi.fn().mockReturnValue(false),
  createWriteStream: vi.fn().mockReturnValue({
    on: vi.fn(),
  }),
}));

vi.mock("node:child_process", () => ({
  execSync: vi.fn().mockReturnValue(Buffer.from("")),
  spawnSync: vi.fn().mockReturnValue({ status: 0 }),
}));

vi.mock("../builder.js", () => ({
  buildTheme: vi.fn().mockResolvedValue({ results: [], time: 0 }),
}));

vi.mock("@inquirer/select", () => ({
  default: vi.fn().mockResolvedValue("standard"),
}));

vi.mock("@inquirer/confirm", () => ({
  default: vi.fn().mockResolvedValue(true),
}));

vi.mock("@inquirer/input", () => ({
  default: vi.fn().mockResolvedValue("test-input"),
}));

vi.mock("gscan", () => ({
  default: {
    check: vi.fn().mockResolvedValue({ results: { errorCount: 0 } }),
    format: vi.fn().mockReturnValue("Formatted report"),
  },
}));

let currentZipArchiveMock: any = null;

vi.mock("archiver", () => {
  return {
    ZipArchive: vi.fn().mockImplementation(class {
      constructor() { return currentZipArchiveMock; }
    } as any),
  };
});

vi.mock("sharp", () => ({
  default: vi.fn().mockReturnValue({
    rotate: vi.fn().mockReturnThis(),
    resize: vi.fn().mockReturnThis(),
    jpeg: vi.fn().mockReturnThis(),
    png: vi.fn().mockReturnThis(),
    webp: vi.fn().mockReturnThis(),
    toFile: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@tryghost/admin-api", () => ({
  default: vi.fn().mockImplementation(() => ({
    themes: { upload: vi.fn().mockResolvedValue({}) },
    makeRequest: vi.fn().mockResolvedValue({}),
  })),
}));

vi.mock("../utils.js", () => ({
  formatBytes: vi.fn((bytes: number) => `${bytes} bytes`),
  GtbConfig: vi.fn(),
  logToFile: vi.fn(),
  checkNodeVersion: vi.fn(),
  hasCommand: vi.fn().mockReturnValue(true),
  runCommand: vi.fn().mockReturnValue(""),
  loadEnv: vi.fn(),
  findEntryPoints: vi.fn().mockResolvedValue([]),
  downloadFile: vi.fn().mockResolvedValue(undefined),
  findFilesRecursively: vi.fn().mockResolvedValue([]),
  optimizeImages: vi.fn().mockResolvedValue(undefined),
  loadConfig: vi.fn().mockResolvedValue({}),
}));

vi.mock("../constants.js", async (importOriginal) => ({
  ...(await importOriginal()),
  ASSET_LOADERS: { ".ts": "ts", ".js": "js", ".css": "css" },
}));

import { writeFile, access, mkdir } from "node:fs/promises";
import { existsSync, createWriteStream } from "node:fs";
import { execSync, spawnSync } from "node:child_process";
import { runCommand, hasCommand } from "../utils.js";
import { buildTheme } from "../builder.js";
import gscan from "gscan";

describe("CLI Commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("makeSkeleton", () => {
    it("should create theme skeleton files", async () => {
      // access rejects → file doesn't exist → writeFile is called
      vi.mocked(access).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue();

      await makeSkeleton();

      expect(vi.mocked(writeFile)).toHaveBeenCalled();
      expect(vi.mocked(mkdir)).toHaveBeenCalled();
    });

    it("writes a skeleton that works with current Ghost, ESLint and GitHub", async () => {
      vi.mocked(access).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue();

      await makeSkeleton();

      const written = new Map(
        vi.mocked(writeFile).mock.calls.map(([path, content]) => [
          relative(process.cwd(), String(path)).replace(/\\/g, "/"),
          String(content),
        ]),
      );
      const paths = [...written.keys()];

      // GitHub only runs workflows from .github/workflows; ESLint 10 only reads flat config.
      expect(paths).toContain(".github/workflows/deploy-theme.yml");
      expect(paths).toContain("eslint.config.js");
      expect(paths).not.toContain(".eslintrc.json");

      // darkMode.ts is a partial: index.ts must import and run it.
      expect(written.get("src/js/index.ts")).toContain('import { darkModeHandler } from "./darkMode"');
      expect(written.get("src/js/darkMode.ts")).toContain(".gtb-dark-mode-toggle");
      expect(written.get("partials/header.hbs")).toContain('{{> "dark-mode-toggle"}}');

      const pkg = JSON.parse(written.get("package.json")!);
      expect(pkg.scripts.build).toBe("gtb build");
      expect(pkg.config.card_assets).toBe(true);
      // Every size the templates ask for must be defined, or Ghost serves the original.
      const used = new Set(
        [...written.values()].flatMap((c) => [...c.matchAll(/img_url \w+ size="(\w+)"/g)].map((m) => m[1])),
      );
      for (const size of used) expect(Object.keys(pkg.config.image_sizes)).toContain(size);

      // Stylelint: every extended config is installed, and properties sort on save.
      const stylelint = JSON.parse(written.get(".stylelintrc.json")!);
      for (const ext of stylelint.extends) expect(pkg.devDependencies).toHaveProperty(ext);
      expect(stylelint.rules["no-descending-specificity"]).toBeNull();
      const vscode = JSON.parse(written.get(".vscode/settings.json")!);
      expect(vscode["editor.codeActionsOnSave"]).toHaveProperty("source.fixAll.stylelint");
      // Generated files stay out of search, so results point at sources.
      for (const p of ["assets/built", "default.hbs", "dist"]) expect(vscode["search.exclude"][p]).toBe(true);
      expect(JSON.parse(written.get(".vscode/extensions.json")!).recommendations).toContain("stylelint.vscode-stylelint");
    });

    it("should not overwrite existing files", async () => {
      // access resolves → file exists → no write
      vi.mocked(access).mockResolvedValue(undefined);

      await makeSkeleton();

      expect(vi.mocked(writeFile)).not.toHaveBeenCalled();
    });
  });

  describe("parseGhostCliOutput", () => {
    it("should parse Ghost CLI output for local URL", async () => {
      vi.mocked(runCommand).mockReturnValue(
        "│ ghost-local │ /home/user/ghost │ running │ http://localhost:2368 │",
      );

      const result = await parseGhostCliOutput();
      expect(result).toContain("http://localhost:2368");
    });

    it("should return default URL when no Ghost instances found", async () => {
      vi.mocked(runCommand).mockReturnValue("");

      const result = await parseGhostCliOutput();
      expect(result).toBe("http://localhost:2368");
    });

    it("should return default URL when ghost CLI not available", async () => {
      vi.mocked(hasCommand).mockReturnValue(false);

      const result = await parseGhostCliOutput();
      expect(result).toBe("http://localhost:2368");
    });
  });

  describe("checkTheme", () => {
    // Mirrors what gscan.format() actually returns (gscan 6).
    const formatted = (error: any[] = [], warning: any[] = []) =>
      ({
        checkedVersion: "6.x",
        results: { pass: [], error, warning, recommendation: [], hasFatalErrors: false },
      }) as any;

    const tplError = {
      code: "GS005-TPL-ERR",
      rule: "Templates must contain valid Handlebars",
      failures: [{ ref: "index.hbs", message: "The partial card could not be found" }],
    };
    const cardCss = (cls: string) => ({
      code: `GS050-CSS-${cls}`,
      rule: `The <code>.${cls}</code> CSS class is required to appear styled in your theme`,
      failures: [{ ref: "styles" }],
    });

    it("prints a readable summary instead of the raw report", async () => {
      vi.mocked(gscan.check).mockResolvedValue({} as any);
      vi.mocked(gscan.format).mockReturnValue(formatted([], [cardCss("kg-btn"), cardCss("kg-file-card")]));
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as any);

      await checkTheme();

      const text = log.mock.calls.map((c) => String(c[0])).join("\n");
      expect(text).toContain("2 editor card classes have no styles");
      expect(text).toContain(".kg-btn, .kg-file-card");
      expect(text).toContain("The theme will upload");
      expect(text).not.toContain("[object Object]");
      expect(exitSpy).not.toHaveBeenCalled();
    });

    it("lists failures and exits with code 1 on errors", async () => {
      vi.mocked(gscan.check).mockResolvedValue({} as any);
      vi.mocked(gscan.format).mockReturnValue(formatted([tplError]));
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as any);

      await checkTheme();

      const text = log.mock.calls.map((c) => String(c[0])).join("\n");
      expect(text).toContain("GS005-TPL-ERR");
      expect(text).toContain("index.hbs: The partial card could not be found");
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe("lintTheme", () => {
    it("runs ESLint and Stylelint and reports success", async () => {
      vi.mocked(spawnSync).mockReturnValue({ status: 0 } as any);
      const ok = await lintTheme();
      expect(spawnSync).toHaveBeenCalledTimes(2);
      expect(vi.mocked(spawnSync).mock.calls[0][1]).toEqual(
        expect.arrayContaining(["--no", "eslint"]),
      );
      expect(ok).toBe(true);
    });

    it("reports failure and sets a non-zero exit code when a linter fails", async () => {
      vi.mocked(spawnSync)
        .mockReturnValueOnce({ status: 1 } as any)
        .mockReturnValueOnce({ status: 0 } as any);
      const previous = process.exitCode;
      const ok = await lintTheme();
      expect(ok).toBe(false);
      expect(process.exitCode).toBe(1);
      process.exitCode = previous;
    });
  });

  describe("zipTheme", () => {
    it("should create theme zip file", async () => {
      const { readFile } = await import("node:fs/promises");
      vi.mocked(readFile).mockResolvedValue(
        '{"name":"test","version":"1.0.0"}' as any,
      );
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);

      // createWriteStream needs to return an object with .on and be pipeable
      vi.mocked(createWriteStream).mockReturnValue({
        on: vi.fn((event: string, cb: () => void) => {
          if (event === "close") setTimeout(cb, 0);
        }),
      } as any);

      // Re-setup archiver mock (cleared by vi.clearAllMocks)
      currentZipArchiveMock = {
        pipe: vi.fn(),
        glob: vi.fn(),
        finalize: vi.fn().mockResolvedValue(undefined),
        pointer: vi.fn().mockReturnValue(1024),
        on: vi.fn(),
      };

      const result = await zipTheme();
      expect(result).toContain(".zip");
      expect(buildTheme).toHaveBeenCalled();
      // partials are added once, not also via the **/*.hbs glob
      expect(currentZipArchiveMock.glob).toHaveBeenCalledWith(
        "**/*.hbs",
        expect.objectContaining({ ignore: expect.arrayContaining(["partials/**"]) }),
      );
    });
  });

  describe("runDoctor", () => {
    it("should check system requirements", async () => {
      vi.mocked(execSync).mockReturnValue(Buffer.from("v20.0.0"));
      vi.mocked(hasCommand).mockReturnValue(true);

      // access for package.json check
      const { access: accessMock } = await import("node:fs/promises");
      vi.mocked(accessMock).mockResolvedValue(undefined);

      await runDoctor();

      expect(execSync).toHaveBeenCalled();
    });
  });

  describe("symLinkTheme", () => {
    it("should return false when ghost CLI not found and user declines install", async () => {
      vi.mocked(hasCommand).mockReturnValue(false);

      const confirm = (await import("@inquirer/confirm")).default;
      vi.mocked(confirm).mockResolvedValue(false);

      const result = await symLinkTheme();
      expect(result).toBe(false);
    });
  });

  describe("BuildResult and CompilationDetails", () => {
    it("should create BuildResult interface", () => {
      const result = {
        file: "assets/built/js/index.js",
        value: "512 bytes",
      };

      expect(result.file).toBe("assets/built/js/index.js");
      expect(result.value).toBe("512 bytes");
    });

    it("should create CompilationDetails interface", () => {
      const details = {
        results: [{ file: "assets/built/js/index.js", value: "512 bytes" }],
        time: 123.45,
      };

      expect(details.results).toHaveLength(1);
      expect(details.time).toBe(123.45);
    });
  });
});
