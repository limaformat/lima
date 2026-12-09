/**
 * The command `lima-language-server`: one client on standard input and
 * output. The package builds this module to `dist/server.js`. It exports
 * nothing, and it starts the server only where it is the program that runs.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createLimaLanguageServer } from "./server.js";

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const args = process.argv.slice(2);
  if (args.length > 0 && !args.every((argument) => argument === "--stdio")) {
    process.stderr.write(
      `lima-language-server: only --stdio is supported; got: ${args.join(" ")}\n`,
    );
    process.exit(1);
  }
  createLimaLanguageServer(process.stdin, process.stdout);
}
