// The command with reporters that throw, as `main.ts` runs it with its own: for the test of an internal error
// (exit-status.test.ts).
import { run } from '../src/lima.ts'

const thrown = (): never => { throw new Error('the reporter threw') }
process.exitCode = await run(process.argv.slice(2), {
	version: '0.0.0', reporters: { text: thrown, github: thrown, json: thrown }, stdout: process.stdout, stderr: process.stderr,
})
