/**
 * The licenses of the npm packages whose code a bundle holds, for the
 * THIRD-PARTY-NOTICES.txt that is shipped beside the bundle. The bundler's
 * metafile names every file a bundle takes in; a file under `node_modules`
 * belongs to the package whose directory holds it.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A file in which a package states its license, or the notices of what it takes in itself. */
const NOTICE_FILE = /^(?:licen[cs]e|notice|thirdpartynotices)/i;
const LICENSE_FILE = /^licen[cs]e/i;
/** The directory of the innermost package of a path, with a scope where the package has one. */
const PACKAGE_DIRECTORY = /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/;
const RULE = "=".repeat(78);

/** The package directories among the inputs of a bundle, each once, in code unit order. */
export function bundledPackages(inputs: readonly string[]): string[] {
  const directories = new Set<string>();
  for (const input of inputs) {
    const directory = PACKAGE_DIRECTORY.exec(input.replaceAll("\\", "/"));
    if (directory) directories.add(directory[0]);
  }
  return [...directories].sort();
}

/**
 * The notices of a bundle named `bundle`: for each package directory under
 * `root`, the package's name and version and every license and notice file
 * at its top, with LF line ends. A package without a license file is an error.
 */
export function thirdPartyNotices(
  bundle: string,
  root: string,
  packages: readonly string[],
): string {
  const sections = packages.map((directory) => {
    const path = join(root, directory);
    const { name, version } = JSON.parse(
      readFileSync(join(path, "package.json"), "utf8"),
    ) as { name: string; version: string };
    const files = readdirSync(path).filter((file) => NOTICE_FILE.test(file)).sort();
    if (!files.some((file) => LICENSE_FILE.test(file))) {
      throw new Error(`${directory} holds no license file`);
    }
    const texts = files.map((file) => {
      const text = readFileSync(join(path, file), "utf8").replaceAll("\r\n", "\n");
      return `${name}/${file}\n\n${text.trim()}`;
    });
    return [`${RULE}\n${name} ${version}\n${RULE}`, ...texts].join("\n\n");
  });
  const head =
    `${bundle} holds code of the npm packages below. For each package, its ` +
    "license and its own notices follow as the package ships them.";
  return [head, ...sections].join("\n\n") + "\n";
}
