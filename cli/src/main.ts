/**
 * The command `lima`. The package builds this module to `dist/lima.js`, which is the program: it has no programmatic
 * API.
 */
import { version } from '../package.json'
import { run } from './lima.ts'
import { reporters } from './report.ts'

// The status is set and the process ends on its own, so that all of the output is written first.
process.exitCode = await run(process.argv.slice(2), { version, reporters, stdout: process.stdout, stderr: process.stderr })
