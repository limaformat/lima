import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { float, int, type FixtureValue } from './fixture.ts'
import { fields, REPLAY_TIMEOUT_MS, runProbe, wireRequest, type Request, type Response, type WireDiagnostic } from './protocol.ts'
import type { compareReplies, Path } from './reduction.ts'
import { decodeCase, type WrittenDiagnostic, type WrittenOutcome } from './suite.ts'
import { stringOf, type Tagged } from './wire.ts'

export const corpusDirectory = join(import.meta.dirname, '../../../lima-2')

export interface Difference {
	path: Path
	origin: { seed: number; index: number; corpusCase?: string }
	partials: Record<string, FixtureValue>
	request: Request & { text: string; strict: boolean }
	reference: Response
	actual: Response
}
export interface ReplayFailure { side: 'TypeScript' | 'probe'; message: string }
interface ReductionCounts { attempts: number; limited: boolean; failed: number; firstFailure?: ReplayFailure }

export interface Group {
	signature: NonNullable<ReturnType<typeof compareReplies>>['signature']
	paths: Path[]
	count: number
	shortest: Difference
}

function members(value: Extract<Tagged, { type: 'mapping' }>): Record<string, FixtureValue> {
	return Object.fromEntries(value.value.map(([key, member]) => [stringOf(key), fixtureValue(member)]))
}

function fixtureValue(value: Tagged): FixtureValue {
	switch (value.type) {
		case 'mapping': {
			const object = members(value)
			return Object.hasOwn(object, '$type') ? { $type: 'mapping', value: object } : object
		}
		case 'sequence': return value.value.map(fixtureValue)
		case 'null': return null
		case 'bool': return value.value
		case 'string': case 'code-units': return stringOf(value)
		case 'int': return int(value.value)
		case 'float': return float(Object.is(value.value, -0) ? '-0.0' : value.value.toExponential())
		case 'instant': return { $type: 'instant', value: value.value }
		default: throw new Error(`unexpected result type ${value.type}`)
	}
}

function writtenOutcome(response: Response): WrittenOutcome {
	if ('exception' in response) throw new Error(`a corpus expectation cannot express the probe exception: ${response.exception}`)
	const diagnostic = (d: WireDiagnostic) => Object.fromEntries(Object.entries(fields(d)).map(([k, v]) => [k, String(v)])) as WrittenDiagnostic
	const warnings = response.warnings.length ? { warnings: response.warnings.map(diagnostic) } : {}
	if ('error' in response) return { error: diagnostic(response.error), ...warnings }
	if ('callError' in response) return { callError: true, ...warnings }
	if (response.result.type !== 'mapping') throw new Error('expected a mapping result')
	return { result: members(response.result), ...warnings }
}

// Resolve existing ancestors before creating anything. An output path may reach the corpus through a symlink.
function physicalPath(path: string): string {
	const parent = dirname(path)
	return existsSync(path) || path === parent ? realpathSync.native(path) : join(physicalPath(parent), basename(path))
}

export function outputDirectory(output: string) {
	const directory = physicalPath(resolve(output))
	const fromCorpus = relative(realpathSync.native(corpusDirectory), directory)
	if (!isAbsolute(fromCorpus) && fromCorpus.split(sep)[0] !== '..')
		throw new Error('the output directory must be outside corpus/lima-2')
	mkdirSync(directory, { recursive: true })
	return directory
}

// JSON's default spelling loses the sign of a floating-point zero.
const signedZero = (_key: string, value: unknown) => Object.is(value, -0) ? JSON.rawJSON('-0') : value

export function openCapture(output: string) {
	const run = mkdtempSync(join(outputDirectory(output), 'run-'))
	const git = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8', timeout: 5000 })
	const commit = git.status === 0 ? git.stdout.trim() : null
	const record = (difference: Difference, group: Group) => ({
		...difference, request: wireRequest(difference.request), signature: group.signature, commit,
	})
	return {
		run,
		original(difference: Difference, group: Group) {
			appendFileSync(join(run, 'differences.jsonl'), JSON.stringify(record(difference, group), signedZero) + '\n')
		},
		candidate(id: string, group: Group, reduced: Difference, referenceProbe: readonly string[], { attempts, limited, failed, firstFailure }: ReductionCounts) {
			const write = (file: string, value: unknown) => writeFileSync(join(run, file), JSON.stringify(value, signedZero, 2) + '\n')
			write(id + '-replies.json', { ...record(reduced, group), count: group.count, attempts, failed, firstFailure, limited })
			const { request } = reduced
			const draft = { id, specVersion: '2.4', rules: ['review-required'], api: request.entry, input: request.text,
				...(request.options === undefined ? {} : { options: request.options }) }
			const expect: Record<string, WrittenOutcome> = {}
			const notes = ['Check the provisional readings against the specification and supply the applicable rules before promotion.']
			for (const strict of [true, false]) {
				const mode = strict ? 'strict' : 'nonStrict'
				const call = { ...request, strict }
				const observed = strict === request.strict
				// A crash or an invalid diagnostic cannot be an expected outcome. Use a representable reply
				// and identify its source. If neither reply fits, leave that mode open for adjudication.
				for (const side of ['TypeScript', 'probe'] as const) {
					try {
						const reply = observed ? (side === 'TypeScript' ? reduced.reference : reduced.actual)
							: runProbe(side === 'TypeScript' ? referenceProbe : group.signature.probe, [call], REPLAY_TIMEOUT_MS)[0]
						const outcome = writtenOutcome(reply)
						decodeCase({ ...draft, expect: { both: outcome } })
						expect[mode] = outcome
						if (side === 'probe') notes.push(`${mode} uses the probe reading.`)
						break
					} catch (error) {
						notes.push(`${mode} ${side}: ${(error as Error).message}`)
					}
				}
			}
			write(id + '.json', { ...draft, notes: notes.join(' '), expect })
		},
	}
}
