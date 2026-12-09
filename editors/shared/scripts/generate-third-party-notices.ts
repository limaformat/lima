/**
 * Writes THIRD-PARTY-NOTICES.txt for each editor whose bundle holds npm
 * packages, and removes it where a bundle holds none. Each editor's own build
 * runs with a metafile, the bundler's account of what the bundle takes in.
 *
 *   bun editors/shared/scripts/generate-third-party-notices.ts [--check]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bundledPackages, thirdPartyNotices } from "../third-party-notices.js";

const EDITORS = resolve(__dirname, "../..");
const NOTICES = "THIRD-PARTY-NOTICES.txt";
const COMMAND = "bun editors/shared/scripts/generate-third-party-notices.ts";

/** The files that the editor's bundle takes in, relative to the editor's directory. */
function bundleInputs(editor: string): string[] {
  const directory = mkdtempSync(join(tmpdir(), "lima-notices-"));
  try {
    const metafile = join(directory, "metafile.json");
    execFileSync(process.execPath, ["run", "build", `--metafile=${metafile}`], {
      cwd: join(EDITORS, editor),
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
    const { inputs } = JSON.parse(readFileSync(metafile, "utf8")) as {
      inputs: Record<string, unknown>;
    };
    return Object.keys(inputs);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const check = process.argv.includes("--check");
for (const editor of ["lsp", "vscode"]) {
  const root = join(EDITORS, editor);
  const packages = bundledPackages(bundleInputs(editor));
  const { name } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    name: string;
  };
  const generated = packages.length ? thirdPartyNotices(name, root, packages) : null;
  const path = join(root, NOTICES);
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (generated === current) continue;
  if (check) {
    throw new Error(`editors/${editor}/${NOTICES} is stale. Regenerate it with: ${COMMAND}`);
  }
  if (generated === null) rmSync(path);
  else writeFileSync(path, generated);
}
