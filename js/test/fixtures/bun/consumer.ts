import type { parse } from '@limaformat/lima'
import value from './app.js'

export { default as lima } from '@limaformat/lima/bun'

type Imported = typeof value
type Parsed = ReturnType<typeof parse>
type IsAny<T> = 0 extends (1 & T) ? true : false

// Check assignability in both directions and reject an any-valued index signature.
export const configHasParseType: IsAny<Imported[keyof Imported]> extends true ? false
	: [Imported, Parsed] extends [Parsed, Imported] ? true : false = true
