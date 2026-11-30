import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parse, parseCore, parseReferences } from '../src/index.ts'
import { __parseWithoutResolveCacheForTest, resolveDocumentReferenceTarget } from '../src/references2.ts'
import { LimaError } from '../src/errors.ts'
import { parseCoreWithPositionedReferences, parseCoreWithPositions } from '../src/core.ts'
import { hasActiveReferences2 } from '../src/scalars.ts'
import { join } from 'node:path'
import { loadCorpus } from '../../corpus/runner/src/loader.ts'
import { assertLimaValue } from './test-helpers.ts'

type CapturedParse =
	| { kind: 'value'; value: unknown; warnings: unknown[] }
	| { kind: 'error'; error: Record<string, unknown>; warnings: unknown[] }

const captureParse = (
	parser: typeof parse,
	input: string,
	options: Parameters<typeof parse>[1],
): CapturedParse => {
	const warnings: unknown[] = []
	try {
		return { kind: 'value', value: parser(input, { ...options, onWarning: (warning) => warnings.push({ ...warning }) }), warnings }
	} catch (error) {
		if (!(error instanceof Error)) return { kind: 'error', error: { thrown: error }, warnings }
		const fields = error instanceof LimaError
			? { code: error.code, line: error.line, column: error.column, token: error.token, key: error.key, partial: error.partial, path: error.path }
			: {}
		return { kind: 'error', error: { name: error.name, message: error.message, ...fields }, warnings }
	}
}

const generatedCacheDocuments = (): string[] => {
	const documents: string[] = []
	const ref = (path: string): string => '${' + path + '}'
	for (let i = 0; i < 1536; i++) {
		const suffix = i.toString(36)
		switch (i % 6) {
			case 0: {
				const edges = i % 5 + 1
				const lines = Array.from({ length: edges }, (_, edge) => `k${edge}: ${ref(`k${edge + 1}`)}`)
				documents.push([...lines, `k${edges}: leaf-${suffix}`, `out: ${ref('k0')}`].join('\n') + '\n')
				break
			}
			case 1:
				documents.push(`base:\n  left: ${suffix}\n  right: [${i}, ${i + 1}]\na: ${ref('base')}\nb: ${ref('base')}\nout: ${ref('a.left')} ${ref('b.left')}\n`)
				break
			case 2:
				documents.push(`a: ${ref('b')}\nb: ${ref('c')}\nc: ${ref('a')}\nout: ${ref('a')}\n`)
				break
			case 3:
				documents.push(`shared:\n  nested:\n    value: ${suffix}\nfirst: ${ref('shared')}\nsecond: ${ref('shared')}\nthird: ${ref('first')}\n`)
				break
			case 4:
				documents.push(`root:\n  a: ${ref('target')}\n  b: ${ref('target')}\ntarget:\n  items: [${i}, ${i + 1}, ${i + 2}]\ncopy: ${ref('root')}\n`)
				break
			default:
				documents.push(`a: ${ref('b')}\nb: ${ref('c')}\nc: ${ref('d')}\nd: ${ref('e')}\ne: ${suffix}\ndiamond: ${ref('a')} ${ref('b')}\n`)
		}
	}
	return documents
}

describe('References 2.0 public API', () => {
	it('matches an uncached resolver oracle across the corpus and generated dependency graphs', () => {
		const corpusRoot = join(import.meta.dirname, '..', '..', 'corpus')
		const loaded = loadCorpus(corpusRoot, ['references-2.0'])
		assert.deepStrictEqual(loaded.failures, [])
		for (const testCase of loaded.cases) {
			const options = {
				strict: testCase.options.strict,
				...(testCase.options.partialsSupplied ? { partials: testCase.options.partials } : {}),
			}
			assert.deepStrictEqual(captureParse(__parseWithoutResolveCacheForTest, testCase.input, options), captureParse(parse, testCase.input, options), testCase.id)
		}
		for (const [index, input] of generatedCacheDocuments().entries()) {
			for (const strict of [false, true]) {
				assert.deepStrictEqual(captureParse(__parseWithoutResolveCacheForTest, input, { strict }), captureParse(parse, input, { strict }), `generated ${index}, strict=${strict}`)
			}
		}
	})

	it('parse resolves document and partial references with the 2.0 syntax', () => {
		assertLimaValue(parse('name: Ada\nlabel: Hello ${name} from $(place.city)', {
			partials: { place: { city: 'London' } },
		}), { name: 'Ada', label: 'Hello Ada from London' })
	})

	it('resolves a sibling under the same top-level key', () => {
		assertLimaValue(parse('a:\n  x: 42\n  y: ${a.x}\n'), { a: { x: 42, y: 42 } })
	})

	it('resolves another branch under the same top-level key', () => {
		assertLimaValue(parse('a:\n  b:\n    x: 42\n  c: ${a.b.x}\n'), { a: { b: { x: 42 }, c: 42 } })
	})

	it('continues to resolve across different top-level keys', () => {
		assertLimaValue(parse('a:\n  x: 42\nb: ${a.x}\n'), { a: { x: 42 }, b: 42 })
	})

	it('parseReferences is an exact compatibility alias', () => {
		assert.strictEqual(parseReferences, parse)
	})

	it('core mode dispatches to the reference-unaware Core result', () => {
		const input = 'copy: ${source}\nsource: 42'
		assert.deepStrictEqual(parse(input, { mode: 'core' }), parseCore(input))
	})

	it('rejects partials in core mode before parsing', () => {
		assert.throws(() => parse('not valid Lima', { mode: 'core', partials: {} }), TypeError)
	})

	it('rejects an unsupported runtime mode', () => {
		assert.throws(() => parse('value: 1', { mode: 'legacy' } as never), TypeError)
	})

	it('keeps References 1.0 tokens literal', () => {
		assertLimaValue(parse('old: ($source)\nsource: 42'), { old: '($source)', source: 42 })
	})

	it('treats the briefly published partial syntax as literal', () => {
		assertLimaValue(parse('old: $(:source)\nsource: 42', { strict: true }), { old: '$(:source)', source: 42 })
	})

	it('interprets $(key) as a partial rather than a document reference', () => {
		assertLimaValue(parse('source: document\ncopy: $(source)', { partials: { source: 'partial' } }), { source: 'document', copy: 'partial' })
	})

	it('refuses an unrelated document target when even a shadowed partial makes limits unverifiable', () => {
		const input = 'big: $(giant)\nbig: replacement\nsafe: value\nprobe: ${safe}\n'
		const giant = Array.from({ length: 4097 }, () => null)
		try {
			parse(input, { partials: { giant } })
			assert.fail('Expected an exception')
		} catch (error) {
			assert.ok(error instanceof LimaError)
			assert.strictEqual((error as LimaError).code, 'INVALID_PARTIAL')
		}

		const parsed = parseCoreWithPositionedReferences(input, { strict: false })
		assert.deepStrictEqual(resolveDocumentReferenceTarget(parsed, 'safe'), { status: 'unverifiable-partials' })
	})

	it('records the source line of an active token inside a block scalar', () => {
		try {
			parse('description: |\n  first line\n  ${missing}\n', { strict: true })
			assert.fail('Expected an exception')
		} catch (error) {
			assert.ok(error instanceof LimaError)
			assert.strictEqual((error as LimaError).line, 3)
			assert.strictEqual((error as LimaError).token, '${missing}')
		}
	})

	it('preserves a token physical line across a block-scalar continuation', () => {
		try {
			parse('description: |\n  first line\n  ^^${missing}\n', { strict: true })
			assert.fail('Expected an exception')
		} catch (error) {
			assert.ok(error instanceof LimaError)
			assert.strictEqual((error as LimaError).line, 3)
			assert.strictEqual((error as LimaError).token, '${missing}')
		}
	})

	it('retains an earlier root insertion when a pure-reference result is copied again', () => {
		const input = `middle: \${base}
base:
  n0:
    n1:
      n2:
        n3:
          v: x
outer:
  n0:
    n1:
      n2:
        n3:
          n4:
            n5:
              n6:
                n7:
                  n8:
                    n9:
                      n10:
                        v: \${middle}`
		try {
			parse(input)
			assert.fail('Expected an exception')
		} catch (error) {
			assert.ok(error instanceof LimaError)
			assert.strictEqual((error as LimaError).code, 'RESOURCE_LIMIT')
			assert.strictEqual((error as LimaError).line, 1)
			assert.strictEqual((error as LimaError).column, 9)
			assert.strictEqual((error as LimaError).token, '${base}')
		}
	})

	it('attributes a deep partial copy only to its document insertion token', () => {
		let deep: unknown = 'leaf'
		for (let i = 15; i >= 0; i--) deep = { [`n${i}`]: deep }
		try {
			parse('outer:\n  v: $(deep)', { partials: { deep } })
			assert.fail('Expected an exception')
		} catch (error) {
			assert.ok(error instanceof LimaError)
			assert.strictEqual((error as LimaError).code, 'RESOURCE_LIMIT')
			assert.strictEqual((error as LimaError).line, 2)
			assert.strictEqual((error as LimaError).column, 6)
			assert.strictEqual((error as LimaError).token, '$(deep)')
		}
	})

	it('marks only structural branches containing active 2.0 tokens', () => {
		const tree = parseCoreWithPositions(
			'inert:\n  nested:\n    value: literal\nactive:\n  nested:\n    value: ${source}\nsource: 42\n',
			{ strict: false },
		)
		assert.strictEqual(hasActiveReferences2(tree.get('inert')!), false)
		assert.strictEqual(hasActiveReferences2(tree.get('active')!), true)
		assertLimaValue(parse('inert:\n  nested:\n    value: literal\nactive:\n  nested:\n    value: ${source}\nsource: 42\n'), { inert: { nested: { value: 'literal' } }, active: { nested: { value: 42 } }, source: 42 })
	})
})
