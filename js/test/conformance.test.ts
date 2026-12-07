import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { loadSuite } from '../../corpus/runner/src/lima-2/suite.ts'
import { runModes } from '../../corpus/runner/src/lima-2/execute.ts'
import * as binding from '../../corpus/runner/src/lima-2/typescript.ts'

const { cases } = loadSuite(join(import.meta.dirname, '..', '..', 'corpus'))
for (const c of cases) test(c.id, () => assert.deepEqual(runModes(c, binding), []))
