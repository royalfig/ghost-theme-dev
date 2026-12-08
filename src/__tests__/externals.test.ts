import { describe, it, expect } from "vitest";
import * as esbuild from "esbuild";
import { EXTERNAL_ASSETS } from "../constants.js";

// Runs real esbuild: the point is how its `external` matching treats these patterns.
async function bundleCss(css: string) {
  const res = await esbuild.build({
    stdin: { contents: css, loader: "css", resolveDir: process.cwd() },
    bundle: true,
    write: false,
    logLevel: "silent",
    external: [...EXTERNAL_ASSETS],
  });
  return res.outputFiles[0].text;
}

describe("EXTERNAL_ASSETS", () => {
  it("leaves site-absolute theme URLs alone, whatever the file type", async () => {
    const out = await bundleCss(`
      .a { background: linear-gradient(45deg in oklab, red, blue), url("/assets/built/img/paper-1200.webp"); }
      .b { background: url("/assets/img/photo.avif"); }
      .c { src: url("/assets/fonts/Font.woff2"); }
      .d { background: url("/assets/video/poster.unknownext"); }
    `);
    expect(out).toContain("/assets/built/img/paper-1200.webp");
    expect(out).toContain("/assets/img/photo.avif");
    expect(out).toContain("/assets/fonts/Font.woff2");
    expect(out).toContain("/assets/video/poster.unknownext");
  });

  it("never externalizes everything with a bare absolute wildcard", () => {
    // "/*" would also match every resolved source path after resolution.
    expect(EXTERNAL_ASSETS).not.toContain("/*");
  });
});
