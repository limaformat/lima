/**
 * Packs the package as a release does, unpacks it, and runs what it provides: the command, in Node. The module of
 * the command exports nothing, for the package has no programmatic API.
 *
 *   bun test
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DidOpenTextDocumentNotification,
  DiagnosticSeverity,
  ExitNotification,
  InitializeRequest,
  InitializedNotification,
  PublishDiagnosticsNotification,
  ShutdownRequest,
  type PublishDiagnosticsParams,
  createProtocolConnection,
} from "vscode-languageserver/node.js";
import { bundledPackages } from "../../shared/third-party-notices.js";

const PACKAGE = join(import.meta.dir, "..");
const TIMEOUT_MS = 300_000;

let unpacked: string;
// The module of the command in the unpacked package, relative to the directory it is unpacked into.
let command: string;

function run(cmd: string[], cwd: string) {
  const result = Bun.spawnSync({ cmd, cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 120_000 });
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function succeed(cmd: string[], cwd: string): string {
  const result = run(cmd, cwd);
  expect(result.status, `${cmd.join(" ")}\n${result.stdout}${result.stderr}`).toBe(0);
  return result.stdout;
}

beforeAll(() => {
  unpacked = mkdtempSync(join(tmpdir(), "lima-language-server-"));
  succeed([process.execPath, "run", "build", `--metafile=${join(unpacked, "metafile.json")}`], PACKAGE);
  succeed([process.execPath, "pm", "pack", "--ignore-scripts", "--destination", unpacked, "--quiet"], PACKAGE);
  const archives = readdirSync(unpacked).filter((file) => file.endsWith(".tgz"));
  expect(archives).toHaveLength(1);
  // An npm archive holds its package in the directory package. The archive is named relative to the directory, since
  // a tar reads a colon in the name of an archive as a remote host.
  succeed(["tar", "-xzf", archives[0]], unpacked);
  const manifest = JSON.parse(readFileSync(join(unpacked, "package", "package.json"), "utf8"));
  command = join("package", manifest.bin["lima-language-server"]);
}, TIMEOUT_MS);

afterAll(() => {
  if (unpacked) rmSync(unpacked, { recursive: true, force: true });
});

test("the packed manifest names the licenses of the parser and the bundled npm packages", () => {
  const licenseOf = (directory: string): string => {
    const { license } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    expect(license, directory).toMatch(/\S/);
    return license;
  };
  const { inputs } = JSON.parse(readFileSync(join(unpacked, "metafile.json"), "utf8"));
  const licenses = new Set(licenseOf(join(PACKAGE, "../../js")).split(" AND "));
  for (const directory of bundledPackages(Object.keys(inputs))) {
    licenses.add(licenseOf(join(PACKAGE, directory)));
  }
  expect(licenseOf(join(unpacked, "package")).split(" AND ").sort()).toEqual([...licenses].sort());
});

test("the command publishes diagnostics for refused URIs and exits with status 0 after shutdown and exit", async () => {
  const { version } = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
  const server = spawn("node", [command, "--stdio"], { cwd: unpacked, stdio: "pipe" });
  let stderr = "";
  server.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise<number | null>((resolve) => server.once("exit", resolve));
  // A command that ends before it answers fails the test at once, with what it wrote.
  const endedEarly = exited.then((status) => {
    throw new Error(`the command exited with status ${status} before it answered\n${stderr}`);
  });
  const client = createProtocolConnection(server.stdout, server.stdin);
  const pending: Array<(params: PublishDiagnosticsParams) => void> = [];
  client.onNotification(PublishDiagnosticsNotification.type, (params) => pending.shift()?.(params));
  client.listen();
  try {
    const initialized = await Promise.race([
      client.sendRequest(InitializeRequest.type, { processId: null, rootUri: null, capabilities: {} }),
      endedEarly,
    ]);
    expect(initialized.serverInfo).toEqual({ name: "lima-language-server", version });
    await client.sendNotification(InitializedNotification.type, {});
    for (const uri of ["file://server.1/share/notes.md", "file:///dir/100%.md", "page.md"]) {
      const report = new Promise<PublishDiagnosticsParams>((resolve) => pending.push(resolve));
      await client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: "markdown", version: 1, text: "---\ndraft: True\n---\n" },
      });
      expect(await Promise.race([report, endedEarly])).toMatchObject({
        uri,
        diagnostics: [{ code: "UNSUPPORTED_YAML", severity: DiagnosticSeverity.Warning }],
      });
    }
    await Promise.race([client.sendRequest(ShutdownRequest.type), endedEarly]);
    await client.sendNotification(ExitNotification.type);
    expect(await exited, stderr).toBe(0);
  } finally {
    client.dispose();
    server.kill();
    await exited;
  }
}, TIMEOUT_MS);

test("the module of the command exports nothing", () => {
  const script = `import * as module from "./${command.replaceAll("\\", "/")}"; console.log(JSON.stringify(Object.keys(module)));`;
  const imported = run(["node", "--input-type=module", "--eval", script], unpacked);
  expect(imported.status, imported.stderr).toBe(0);
  expect(imported.stdout).toBe("[]\n");
}, TIMEOUT_MS);
