import { readFileSync } from 'node:fs'
import { typescriptOutcomes } from '../src/differential.ts'

const numberKind = process.argv[2]
if (numberKind !== 'int' && numberKind !== 'float') throw new Error('Expected int or float')
const documents: string[] = JSON.parse(readFileSync(0, 'utf8'))

function typed(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(typed)
	if (value === null || typeof value !== 'object') return value
	if ('$number' in value) {
		return numberKind === 'int' ? { $int: String(value.$number) } : { $float: value.$number }
	}
	return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, typed(child)]))
}

if (documents.some((document) => document.includes('boom'))) {
	process.stderr.write('\r\nprobe failed\r\nmore details\r\n')
	process.exitCode = 3
} else {
	const empty = { value: { $map: {} }, warnings: [] }
	console.log(JSON.stringify(documents.flatMap((document) => document.includes('odd') ? [empty, empty]
		: typescriptOutcomes(document).map((outcome) => 'value' in outcome ? { ...outcome, value: typed(outcome.value) } : outcome))))
}
