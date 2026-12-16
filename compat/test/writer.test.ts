import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadSuite } from '../../corpus/runner/src/lima-2/suite.ts'
import { runWriterCorpus } from '../../corpus/runner/src/lima-2/writer-run.ts'
import { checkWriterYaml } from '../src/writer-yaml.ts'

test('canonical Core writer cases and generated values agree with the YAML baseline', () => {
	const { writerCases, generatedWriters } = loadSuite(join(import.meta.dirname, '..', '..', 'corpus'))
	const result = runWriterCorpus([...writerCases, ...generatedWriters], { checkYaml: checkWriterYaml })
	assert.deepEqual(result.failures, [])
})
