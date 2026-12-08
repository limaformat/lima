// A faulty probe for the protocol tests. By default it answers every request with an empty mapping and no warnings.
// A numeric argument exits with that status, 'silent' answers nothing and 'unterminated' omits the final line break.
import { readFileSync } from 'node:fs'

const mode = process.argv[2] ?? ''
const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
const answers = requests.map(({ id }) => JSON.stringify({ id, result: {}, warnings: [] }) + '\n').join('')
if (/^[1-9]$/.test(mode)) process.exitCode = Number(mode)
else if (mode === 'unterminated') process.stdout.write(answers.trimEnd())
else if (mode !== 'silent') process.stdout.write(answers)
