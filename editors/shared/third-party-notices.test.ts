import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledPackages, thirdPartyNotices } from "./third-party-notices.js";

test("a bundle's packages are the innermost node_modules or vendor directories of its inputs", () => {
  expect(
    bundledPackages([
      "src/server.ts",
      "../shared/frontmatter.ts",
      "../../cli/vendor/yaml/browser/dist/index.js",
      "../../js/src/unicode-key-table.ts",
      "node_modules/vscode-jsonrpc/lib/node/main.js",
      "node_modules/vscode-jsonrpc/lib/common/is.js",
      "node_modules/@scope/name/index.js",
      "node_modules/outer/node_modules/inner/lib/index.js",
      "node_modules\\windows\\index.js",
    ]),
  ).toEqual([
    "../../cli/vendor/yaml",
    "node_modules/@scope/name",
    "node_modules/outer/node_modules/inner",
    "node_modules/vscode-jsonrpc",
    "node_modules/windows",
  ]);
  expect(bundledPackages(["src/extension.ts", "../../js/src/index.ts"])).toEqual([]);
});

test("the notices give each package's version and every license and notice file it ships", () => {
  const root = mkdtempSync(join(tmpdir(), "lima-notices-test-"));
  try {
    const write = (directory: string, files: Record<string, string>): void => {
      mkdirSync(join(root, directory), { recursive: true });
      for (const [file, text] of Object.entries(files)) {
        writeFileSync(join(root, directory, file), text);
      }
    };
    write("node_modules/first", {
      "package.json": '{"name":"first","version":"1.2.3"}',
      "License.txt": "Copyright (c) First\r\n\r\nPermission is granted.\r\n",
      "thirdpartynotices.txt": "First takes in Other.\n",
      "README.md": "not a notice",
    });
    write("node_modules/@scope/second", {
      "package.json": '{"name":"@scope/second","version":"0.1.0"}',
      LICENSE: "Copyright (c) Second\n",
    });
    write("node_modules/unlicensed", { "package.json": '{"name":"unlicensed","version":"1.0.0"}' });

    const rule = "=".repeat(78);
    expect(
      thirdPartyNotices("bundle", root, ["node_modules/@scope/second", "node_modules/first"]),
    ).toBe(
      [
        "bundle holds code of the npm packages below. For each package, its license and its own notices follow as the package ships them.",
        `${rule}\n@scope/second 0.1.0\n${rule}`,
        "@scope/second/LICENSE\n\nCopyright (c) Second",
        `${rule}\nfirst 1.2.3\n${rule}`,
        "first/License.txt\n\nCopyright (c) First\n\nPermission is granted.",
        "first/thirdpartynotices.txt\n\nFirst takes in Other.",
      ].join("\n\n") + "\n",
    );
    expect(() => thirdPartyNotices("bundle", root, ["node_modules/unlicensed"])).toThrow(
      "node_modules/unlicensed holds no license file",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
