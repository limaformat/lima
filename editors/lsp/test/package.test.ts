/**
 * Packs the package as a release does, unpacks it into a consumer that has nothing else, and uses it there as
 * README.md documents: in Node, by the name of the package and the path of its module, through the one function it
 * exports. A server ends the process it runs in, so each use is a process of its own.
 *
 *   bun test
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PACKAGE = join(import.meta.dir, "..");
const NAME = "@limaformat/lima-language-server";
const MODULE = "dist/server.js";
const TIMEOUT_MS = 300_000;

// What a consumer runs. A case names what the script does with the server, in order.
const SCRIPT = `
import { PassThrough } from "node:stream";
import * as module from "${NAME}/${MODULE}";

const input = new PassThrough();
const output = new PassThrough();
const server = module.createLimaLanguageServer(input, output, { debounceMs: 0 });
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  input.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
};
// The server has taken the shutdown request once it answers it.
const shutdown = () => new Promise((resolve) => {
  let received = "";
  output.on("data", (chunk) => {
    received += chunk;
    if (received.includes('"id":1')) resolve();
  });
  send({ id: 1, method: "shutdown" });
});
const steps = {
  describe: () => console.log(JSON.stringify({
    exports: Object.keys(module),
    members: Object.keys(server).sort(),
    connection: typeof server.connection.sendDiagnostics,
    documents: server.documents.documents.all(),
  })),
  dispose: () => server.dispose(),
  shutdown,
  end: () => input.end(),
  close: () => input.destroy(),
  exit: () => send({ method: "exit" }),
  // Nothing but the server can end the process now, so a server that left it running fails the case by its timeout.
  stay: () => setInterval(() => {}, 1000),
};
for (const step of process.argv.slice(2)) await steps[step]();
`;

let consumer: string;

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
  consumer = mkdtempSync(join(tmpdir(), "lima-language-server-"));
  succeed([process.execPath, "run", "build"], PACKAGE);
  succeed([process.execPath, "pm", "pack", "--ignore-scripts", "--destination", consumer, "--quiet"], PACKAGE);
  const archives = readdirSync(consumer);
  expect(archives).toHaveLength(1);
  // An npm archive holds its package in the directory package. The archive is named relative to the consumer, since
  // a tar reads a colon in the name of an archive as a remote host.
  succeed(["tar", "-xzf", archives[0]], consumer);
  mkdirSync(join(consumer, "node_modules", "@limaformat"), { recursive: true });
  renameSync(join(consumer, "package"), join(consumer, "node_modules", NAME));
  writeFileSync(join(consumer, "package.json"), '{"type":"module"}\n');
  writeFileSync(join(consumer, "use.mjs"), SCRIPT);
}, TIMEOUT_MS);

afterAll(() => {
  if (consumer) rmSync(consumer, { recursive: true, force: true });
});

const use = (...steps: string[]) => run(["node", "use.mjs", ...steps], consumer);

test("the module of the package exports the server's factory, and importing it starts no server", () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
  expect(manifest.name).toBe(NAME);
  expect(manifest.bin).toEqual({ "lima-language-server": MODULE });

  // A server on the standard input, which is at its end here, would end the process with status 1.
  const used = use("describe", "dispose");
  expect(used.status, used.stderr).toBe(0);
  expect(JSON.parse(used.stdout)).toEqual({
    exports: ["createLimaLanguageServer"],
    members: ["connection", "dispose", "documents"],
    connection: "function",
    documents: [],
  });
}, TIMEOUT_MS);

// README.md, "Programmatic use". The status is 0 after a shutdown request and 1 otherwise.
for (const [name, steps, status] of [
  ["the end of the input ends the process", ["end"], 1],
  ["the input closing ends the process", ["close"], 1],
  ["the exit notification ends the process", ["exit"], 1],
  ["the end of the input after a shutdown request ends the process", ["shutdown", "end"], 0],
  ["the exit notification after a shutdown request ends the process", ["shutdown", "exit"], 0],
  ["dispose() leaves the process to the server: the end of the input still ends it", ["dispose", "end"], 1],
  ["dispose() after a shutdown request leaves the status of the end at 0", ["shutdown", "dispose", "end"], 0],
] as const) {
  test(`${name}, with status ${status}`, () => {
    const used = use("stay", ...steps);
    expect(used.status, used.stderr).toBe(status);
    expect(used.stdout).toBe("");
  }, TIMEOUT_MS);
}

test("the command of the package serves its standard input, and ends with it", () => {
  const command = join("node_modules", NAME, MODULE);
  const served = run(["node", command, "--stdio"], consumer);
  expect(served.status, served.stderr).toBe(1);
  expect(served.stdout).toBe("");
  const refused = run(["node", command, "--socket=1"], consumer);
  expect(refused.status, refused.stderr).toBe(1);
  expect(refused.stderr).toContain("lima-language-server: only --stdio is supported; got: --socket=1\n");
}, TIMEOUT_MS);
