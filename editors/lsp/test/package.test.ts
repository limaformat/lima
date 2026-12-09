/**
 * Builds the module the package ships and uses it as README.md documents:
 * by its path in the package, through the one function it exports.
 *
 *   bun test
 */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

const PACKAGE = join(import.meta.dir, "..");
const MODULE = "dist/server.js";
const TIMEOUT_MS = 300_000;

test("the module of the package exports the server's factory, and importing it starts no server", async () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
  expect(manifest.bin).toEqual({ "lima-language-server": MODULE });
  expect(manifest.files).toContain("dist");

  const build = Bun.spawnSync({
    cmd: [process.execPath, "run", "build"],
    cwd: PACKAGE,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120_000,
  });
  expect(build.exitCode, `${build.stdout}${build.stderr}`).toBe(0);

  const module = await import(pathToFileURL(join(PACKAGE, MODULE)).href);
  expect(Object.keys(module)).toEqual(["createLimaLanguageServer"]);

  const server = module.createLimaLanguageServer(new PassThrough(), new PassThrough(), { debounceMs: 0 });
  try {
    expect(Object.keys(server).sort()).toEqual(["connection", "dispose", "documents"]);
    expect(typeof server.connection.sendDiagnostics).toBe("function");
    expect(server.documents.documents.all()).toEqual([]);
  } finally {
    server.dispose();
  }
}, TIMEOUT_MS);
