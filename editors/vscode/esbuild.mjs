/**
 * Bundles src/extension.ts (and the Lima parser it imports from ../../js
 * source) into dist/extension.js as a single CommonJS file for VS Code.
 *
 *   bun run esbuild.mjs [--watch] [--production] [--metafile=<path>]
 *
 * --metafile writes esbuild's account of the build to <path>: every file the
 * bundle takes in. The third-party notices are checked against it.
 */

import { writeFileSync } from "node:fs";
import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");
const metafileOption = "--metafile=";
const metafile = process.argv
  .find((argument) => argument.startsWith(metafileOption))
  ?.slice(metafileOption.length);

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  platform: "node",
  format: "cjs",
  target: "node18",
  // `vscode` is provided by the host at runtime and must not be bundled.
  external: ["vscode"],
  sourcemap: !production,
  minify: production,
  metafile: metafile !== undefined,
  logLevel: "info",
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log("esbuild: watching…");
} else {
  const result = await build(options);
  if (metafile !== undefined) {
    writeFileSync(metafile, JSON.stringify(result.metafile));
  }
}
