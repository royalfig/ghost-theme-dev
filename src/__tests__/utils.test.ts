import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

vi.mock("node:fs", () => ({
  existsSync: vi.fn(),
  appendFileSync: vi.fn(),
  readFileSync: vi.fn(),
  lstatSync: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  readdir: vi.fn(),
  stat: vi.fn(),
  copyFile: vi.fn(),
  unlink: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execSync: vi.fn(),
  spawnSync: vi.fn(),
}));

vi.mock("sharp", () => ({
  __esModule: true,
  default: vi.fn(),
}));

import {
  formatBytes,
  loadConfig,
  findEntryPoints,
  hasCommand,
  runCommand,
  loadEnv,
  findFilesRecursively,
  optimizeImages,
  isIgnoredPath,
} from "../utils.js";
import { execSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, lstatSync } from "node:fs";
import { readFile, writeFile, readdir, stat, copyFile, unlink } from "node:fs/promises";
import sharp from "sharp";

describe("formatBytes", () => {
  it("should format bytes to human-readable format", () => {
    expect(formatBytes(1024)).toBe("1 KiB");
    expect(formatBytes(1048576)).toBe("1 MiB");
    expect(formatBytes(1073741824)).toBe("1 GiB");
  });

  it("should handle zero bytes", () => {
    expect(formatBytes(0)).toBe("0 Bytes");
  });

  it("should handle custom decimals", () => {
    expect(formatBytes(1024, 0)).toBe("1 KiB");
    expect(formatBytes(1024, 4)).toBe("1 KiB");
  });

  it("should handle negative decimals", () => {
    expect(formatBytes(1024, -1)).toBe("1 KiB");
  });

  it("should format non-round values", () => {
    expect(formatBytes(1536)).toBe("1.5 KiB");
  });
});
describe("findEntryPoints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return empty array if no entry points found", async () => {
    vi.mocked(readdir).mockRejectedValue(new Error("Not found"));

    const result = await findEntryPoints("src/js", [".css"]);
    expect(result).toHaveLength(0);
  });

  it("should discover entry points in top-level subdirectories", async () => {
    let callCount = 0;
    vi.mocked(readdir).mockReset().mockImplementation(async (...args: any[]) => {
      callCount++;
      if (callCount === 1) {
        return [
          { name: "js", isDirectory: () => true, isFile: () => false },
          { name: "css", isDirectory: () => true, isFile: () => false },
        ] as any;
      }
      if (callCount === 2) {
        return [
          { name: "index.ts", isDirectory: () => false, isFile: () => true },
          { name: "utils.ts", isDirectory: () => false, isFile: () => true },
        ] as any;
      }
      return [
        { name: "index.css", isDirectory: () => false, isFile: () => true },
      ] as any;
    });

    const result = await findEntryPoints("src", [".ts", ".css"]);

    expect(result).toEqual(
      expect.arrayContaining([
        expect.stringContaining("js/index.ts"),
        expect.stringContaining("css/index.css"),
      ]),
    );
  });

  it("treats top-level siblings of index as partials, not entry points", async () => {
    vi.mocked(readdir).mockReset().mockResolvedValue([
      { name: "index.css", isDirectory: () => false, isFile: () => true },
      { name: "footer.css", isDirectory: () => false, isFile: () => true },
      { name: "post-list.css", isDirectory: () => false, isFile: () => true },
    ] as any);

    const result = await findEntryPoints("src/css", [".css"]);

    expect(result.map((p) => p.replace(/\\/g, "/"))).toEqual(["src/css/index.css"]);
  });

  it("should discover entry points in nested subdirectories (2-level recursion)", async () => {
    let callCount = 0;
    vi.mocked(readdir).mockReset().mockImplementation(async (...args: any[]) => {
      callCount++;
      if (callCount === 1) {
        return [
          { name: "critical", isDirectory: () => true, isFile: () => false },
          { name: "index.css", isDirectory: () => false, isFile: () => true },
        ] as any;
      }
      if (callCount === 2) {
        return [
          { name: "home", isDirectory: () => true, isFile: () => false },
          { name: "index.css", isDirectory: () => false, isFile: () => true },
          { name: "reset.css", isDirectory: () => false, isFile: () => true },
        ] as any;
      }
      return [
        { name: "index.css", isDirectory: () => false, isFile: () => true },
      ] as any;
    });

    const result = await findEntryPoints("src/css", [".css"]);

    expect(result).toEqual(
      expect.arrayContaining([
        expect.stringContaining("critical/home/index.css"),
        expect.stringContaining("index.css"),
      ]),
    );
  });

  it("should only pick up index/critical files in subdirectories", async () => {
    vi.mocked(readdir).mockClear().mockReset();
    let callCount = 0;
    vi.mocked(readdir).mockImplementation(async (...args: any[]) => {
      callCount++;
      if (callCount === 1) {
        return [
          { name: "css", isDirectory: () => true, isFile: () => false },
        ] as any;
      }
      return [
        { name: "util.css", isDirectory: () => false, isFile: () => true },
        { name: "reset.css", isDirectory: () => false, isFile: () => true },
      ] as any;
    });

    const result = await findEntryPoints("src", [".css"]);

    expect(result).toHaveLength(0);
  });

  it("should skip built/dist/node_modules directories", async () => {
    vi.mocked(readdir).mockReset().mockImplementation(async (...args: any[]) => {
      return [
        { name: "built", isDirectory: () => true, isFile: () => false },
        { name: "dist", isDirectory: () => true, isFile: () => false },
        { name: "node_modules", isDirectory: () => true, isFile: () => false },
      ] as any;
    });

    const result = await findEntryPoints("src", [".ts"]);

    expect(result).toHaveLength(0);
  });
});


describe("checkNodeVersion", () => {
  let checkNodeVersion: typeof import("../utils.js").checkNodeVersion;

  beforeEach(async () => {
    vi.resetModules();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should not warn if execSync fails (e.g. npm not available)", async () => {
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn().mockImplementation(() => {
        throw new Error("not found");
      }),
      spawnSync: vi.fn(),
    }));
    vi.doMock("node:fs", () => ({
      existsSync: vi.fn(),
      appendFileSync: vi.fn(),
    }));
    vi.doMock("node:fs/promises", () => ({
      readFile: vi.fn(),
      stat: vi.fn(),
      readdir: vi.fn(),
      mkdir: vi.fn(),
      writeFile: vi.fn(),
    }));

    const mod = await import("../utils.js");
    mod.checkNodeVersion();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("should warn if version is incompatible", async () => {
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn().mockReturnValue(Buffer.from("^18.0.0")),
      spawnSync: vi.fn(),
    }));
    vi.doMock("node:fs", () => ({
      existsSync: vi.fn(),
      appendFileSync: vi.fn(),
    }));
    vi.doMock("node:fs/promises", () => ({
      readFile: vi.fn(),
      stat: vi.fn(),
      readdir: vi.fn(),
      mkdir: vi.fn(),
      writeFile: vi.fn(),
    }));

    vi.spyOn(process, "versions", "get").mockReturnValue({
      node: "20.0.0",
      ares: "",
      http_parser: "",
      modules: "",
      openssl: "",
      uv: "",
      v8: "",
      zlib: "",
    } as any);

    const mod = await import("../utils.js");
    mod.checkNodeVersion();
    expect(console.warn).toHaveBeenCalled();
  });

  it("should only check once", async () => {
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn().mockReturnValue(Buffer.from("^18.0.0")),
      spawnSync: vi.fn(),
    }));
    vi.doMock("node:fs", () => ({
      existsSync: vi.fn(),
      appendFileSync: vi.fn(),
    }));
    vi.doMock("node:fs/promises", () => ({
      readFile: vi.fn(),
      stat: vi.fn(),
      readdir: vi.fn(),
      mkdir: vi.fn(),
      writeFile: vi.fn(),
    }));

    vi.spyOn(process, "versions", "get").mockReturnValue({
      node: "20.0.0",
      ares: "",
      http_parser: "",
      modules: "",
      openssl: "",
      uv: "",
      v8: "",
      zlib: "",
    } as any);

    const mod = await import("../utils.js");
    mod.checkNodeVersion();
    const callCountAfterFirst = (console.warn as any).mock.calls.length;
    expect(callCountAfterFirst).toBeGreaterThan(0);

    mod.checkNodeVersion();
    expect((console.warn as any).mock.calls.length).toBe(callCountAfterFirst);
  });
});

describe("loadConfig", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return empty object if no config found", async () => {
    vi.mocked(stat).mockRejectedValue(new Error("Not found"));
    vi.mocked(readFile).mockRejectedValue(new Error("Not found"));
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await loadConfig();
    expect(result).toEqual({});
  });
});

describe("hasCommand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return true if command exists", () => {
    vi.mocked(spawnSync).mockReturnValue({ status: 0 } as any);
    expect(hasCommand("node")).toBe(true);
  });

  it("should return false if command does not exist", () => {
    vi.mocked(spawnSync).mockReturnValue({ status: 1 } as any);
    expect(hasCommand("nonexistent-command")).toBe(false);
  });
});

describe("runCommand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return command output in silent mode", () => {
    vi.mocked(execSync).mockReturnValue(Buffer.from("hello"));
    const result = runCommand("echo hello", true);
    expect(result).toBe("hello");
  });

  it("should throw error if command fails and not silent", () => {
    vi.mocked(execSync).mockImplementation(() => {
      throw new Error("Command failed");
    });
    expect(() => runCommand("bad-cmd")).toThrow("Command failed");
  });

  it("should return null if command fails in silent mode", () => {
    vi.mocked(execSync).mockImplementation(() => {
      throw new Error("Command failed");
    });
    const result = runCommand("bad-cmd", true);
    expect(result).toBeNull();
  });
});

describe("loadEnv", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TEST_LOAD_ENV_VAR;
  });

  afterEach(() => {
    delete process.env.TEST_LOAD_ENV_VAR;
  });

  it("should not throw error if .env does not exist", async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    await expect(loadEnv()).resolves.not.toThrow();
  });

  it("should load env variables from .env file", async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFile).mockResolvedValue(
      "TEST_LOAD_ENV_VAR=hello" as any,
    );
    await loadEnv();
    expect(process.env.TEST_LOAD_ENV_VAR).toBe("hello");
  });
});

describe("findFilesRecursively", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return empty array if directory does not exist", async () => {
    vi.mocked(readdir).mockRejectedValue(new Error("Not found"));
    const result = await findFilesRecursively("nonexistent");
    expect(result).toHaveLength(0);
  });
});

/** sharp chain: sharp(file).clone().rotate().resize() → jpeg()/toFormat() → toFile()/toBuffer(). */
function setupSharpMock(encodedBytes = 10) {
  const toFileMock = {
    toFile: vi.fn().mockResolvedValue(undefined),
    toBuffer: vi.fn().mockResolvedValue(Buffer.alloc(encodedBytes)),
  };
  const resizeMock = {
    jpeg: vi.fn().mockReturnValue(toFileMock),
    toFormat: vi.fn().mockReturnValue(toFileMock),
  };
  const mockSharp: any = {
    rotate: vi.fn().mockReturnValue({ resize: vi.fn().mockReturnValue(resizeMock) }),
  };
  mockSharp.clone = vi.fn().mockReturnValue(mockSharp);
  (sharp as any).mockImplementation(() => mockSharp);
  return { toFileMock, mockSharp, resizeMock };
}

describe("optimizeImages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readdir).mockClear();
    vi.mocked(stat).mockClear();
  });

  it("should skip if src/img directory does not exist", async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    await optimizeImages("/test/path");
    expect(vi.mocked(readdir)).not.toHaveBeenCalled();
  });

  it("should copy SVG files without processing", async () => {
    vi.mocked(readdir).mockResolvedValue(["image.svg"] as any);
    vi.mocked(stat).mockResolvedValue({ isDirectory: () => false } as any);
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue("{}");

    const { toFileMock } = setupSharpMock();

    await optimizeImages("/test/path");

    expect(readdir).toHaveBeenCalledWith("/test/path/src/img");
    expect(toFileMock.toFile).not.toHaveBeenCalled();
  });

  it("should process non-SVG images with multiple sizes", async () => {
    const pkgContent = JSON.stringify({
      config: {
        image_sizes: {
          s: { width: 300 },
          m: { width: 600 },
        },
      },
    });

    vi.mocked(readdir).mockResolvedValue(["image.jpg"] as any);
    vi.mocked(stat).mockResolvedValue({ isDirectory: () => false, size: 1000 } as any);
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(pkgContent);

    const { toFileMock, resizeMock } = setupSharpMock();

    await optimizeImages("/test/path");

    expect(readdir).toHaveBeenCalledWith("/test/path/src/img");
    // Per width: one webp + one avif file, and the re-encoded original.
    expect(toFileMock.toFile).toHaveBeenCalledTimes(4);
    expect(writeFile).toHaveBeenCalledTimes(2);
    // Same settings as Ghost's image-transform: sharp defaults, mozjpeg for JPEG.
    expect(resizeMock.jpeg).toHaveBeenCalledWith({ mozjpeg: true });
    expect(resizeMock.toFormat.mock.calls.map((c) => c.length === 1 && c[0])).toEqual(
      expect.arrayContaining(["webp", "avif"]),
    );
    // Animation is read only for formats that keep it (WebP).
    expect(sharp).toHaveBeenCalledWith(expect.stringContaining("image.jpg"), { animated: true });
  });

  it("keeps the original bytes when re-encoding doesn't make the file smaller", async () => {
    vi.mocked(readdir).mockResolvedValue(["image.jpg"] as any);
    vi.mocked(stat).mockResolvedValue({ isDirectory: () => false, size: 5 } as any);
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ config: { image_sizes: { s: { width: 300 } } } }));

    setupSharpMock(50);

    await optimizeImages("/test/path", true);

    expect(writeFile).not.toHaveBeenCalled();
    expect(copyFile).toHaveBeenCalledWith(
      expect.stringContaining("src/img/image.jpg"),
      expect.stringContaining("assets/built/img/image-300.jpg"),
    );
  });

  it("should skip already optimized files when force is false", async () => {
    vi.mocked(readdir).mockResolvedValue(["image.jpg"] as any);
    vi.mocked(stat).mockResolvedValue({ isDirectory: () => false } as any);
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue("{}");
    vi.mocked(lstatSync).mockReturnValue({ mtimeMs: 1000 } as any);

    const { toFileMock } = setupSharpMock();

    await optimizeImages("/test/path");

    expect(readdir).toHaveBeenCalledWith("/test/path/src/img");
    expect(toFileMock.toFile).not.toHaveBeenCalled();
  });

  it("should process all files when force is true", async () => {
    const pkgContent = JSON.stringify({
      config: {
        image_sizes: {
          s: { width: 300 },
        },
      },
    });

    vi.mocked(readdir).mockResolvedValue(["image.jpg"] as any);
    vi.mocked(stat).mockResolvedValue({ isDirectory: () => false, size: 1000 } as any);
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(pkgContent);
    vi.mocked(lstatSync).mockReturnValue({ mtimeMs: 1000 } as any);

    const { toFileMock } = setupSharpMock();

    await optimizeImages("/test/path", true);

    expect(readdir).toHaveBeenCalledWith("/test/path/src/img");
    expect(toFileMock.toFile).toHaveBeenCalledTimes(2);
    expect(toFileMock.toBuffer).toHaveBeenCalledTimes(1);
  });
});

describe("isIgnoredPath", () => {
  const file = { isFile: () => true } as any;

  it("ignores node_modules, dist and assets/built by whole path segment", () => {
    expect(isIgnoredPath("node_modules/x/index.js")).toBe(true);
    expect(isIgnoredPath("dist")).toBe(true);
    expect(isIgnoredPath("dist/theme.zip")).toBe(true);
    expect(isIgnoredPath("assets/built/css/index.css")).toBe(true);
  });

  it("watches files whose names merely contain 'dist'", () => {
    expect(isIgnoredPath("partials/distance.hbs", file)).toBe(false);
    expect(isIgnoredPath("src/css/components/distribution.css")).toBe(false);
  });

  it("watches images, fonts, locales and package.json", () => {
    expect(isIgnoredPath("src/img/hero.png")).toBe(false);
    expect(isIgnoredPath("src/img/hero.png", file)).toBe(false);
    expect(isIgnoredPath("assets/fonts/inter.woff2")).toBe(false);
    expect(isIgnoredPath("locales/en.json")).toBe(false);
    expect(isIgnoredPath("package.json", file)).toBe(false);
  });

  it("ignores dotfiles, lockfiles, the debug log and unrelated file types", () => {
    expect(isIgnoredPath(".git/HEAD")).toBe(true);
    expect(isIgnoredPath("package-lock.json")).toBe(true);
    expect(isIgnoredPath("gtb-debug.log")).toBe(true);
    expect(isIgnoredPath("README.md", file)).toBe(true);
  });

  it("does not ignore directories", () => {
    expect(isIgnoredPath(".")).toBe(false);
    expect(isIgnoredPath("partials")).toBe(false);
  });
});
