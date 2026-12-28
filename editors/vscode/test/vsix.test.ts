/**
 * Packages the extension as a release does and reads the names in the VSIX.
 * Of the extension's directory a VSIX holds what the package.json "files" list
 * names, with package.json and the README, which vsce packs unasked, whatever
 * an earlier build left in dist/: a development build writes a source map there.
 *
 *   bun test
 */

import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const EXTENSION = join(import.meta.dir, "..");
const TIMEOUT_MS = 300_000;

function run(...script: string[]): void {
  const result = Bun.spawnSync({
    cmd: [process.execPath, "run", ...script],
    cwd: EXTENSION,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`bun run ${script.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  }
}

/**
 * The file names in a zip archive, from its central directory (APPNOTE
 * 4.3.12 and 4.3.16). Neither Node nor Bun reads a zip archive, and the names
 * are all this test needs.
 */
function zipNames(archive: Buffer): string[] {
  const end = archive.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("no end of central directory: not a zip archive");
  const count = archive.readUInt16LE(end + 10);
  if (count === 0xffff) throw new Error("a zip64 archive, which this test does not read");
  const names: string[] = [];
  let at = archive.readUInt32LE(end + 16);
  for (let entry = 0; entry < count; entry++) {
    if (archive.readUInt32LE(at) !== 0x02014b50) {
      throw new Error(`no central directory entry at byte ${at}`);
    }
    const [name, extra, comment] = [28, 30, 32].map((field) => archive.readUInt16LE(at + field));
    names.push(archive.toString("utf8", at + 46, at + 46 + name));
    at += 46 + name + extra + comment;
  }
  return names;
}

test("the VSIX holds the listed files and what vsce adds, with and without an earlier development build", () => {
  const directory = mkdtempSync(join(tmpdir(), "lima-vsix-"));
  try {
    const packaged = (name: string): string[] => {
      const path = join(directory, name);
      run("package", "--out", path);
      return zipNames(readFileSync(path)).sort();
    };
    rmSync(join(EXTENSION, "dist"), { recursive: true, force: true });
    const clean = packaged("clean.vsix");
    run("build");
    const afterDevelopmentBuild = packaged("after-development-build.vsix");

    // vsce adds its two manifests, package.json and the README, and renames the license, the README and the changelog.
    expect(clean).toEqual([
      "[Content_Types].xml",
      "extension.vsixmanifest",
      "extension/LICENSE-UNICODE",
      "extension/LICENSE.txt",
      "extension/THIRD-PARTY-NOTICES.txt",
      "extension/changelog.md",
      "extension/dist/extension.js",
      "extension/icon.png",
      "extension/language-configuration.json",
      "extension/package.json",
      "extension/readme.md",
      "extension/syntaxes/lima.markdown-injection.json",
      "extension/syntaxes/lima.tmLanguage.json",
    ]);
    expect(afterDevelopmentBuild).toEqual(clean);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, TIMEOUT_MS);
