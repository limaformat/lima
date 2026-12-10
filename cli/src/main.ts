/**
 * The command `lima`. The package builds this module to `dist/lima.js`, which is the program: it has no programmatic
 * API. The manifest is imported as Node.js takes JSON, whole and with its type, not by a name, so that this module also
 * runs as its source has it, under a Node.js that strips its types.
 */
import manifest from '../package.json' with { type: 'json' }
import { run } from './lima.ts'
import { reporters } from './report.ts'

// The status is set and the process ends on its own, so that all of the output is written first.
process.exitCode = await run(process.argv.slice(2), { version: manifest.version, reporters, stdout: process.stdout, stderr: process.stderr })
