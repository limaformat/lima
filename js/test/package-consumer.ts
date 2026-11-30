import { LimaError, outline, parse, parseCore, parseReferences } from '@limaformat/lima'
import type { CoreOptions, Diagnostic, LimaOutline, ParseOptions, ReferencesOptions } from '@limaformat/lima'

const document = 'title: Hello'
const onWarning = (warning: Diagnostic) => console.warn(warning.message)
const coreOptions: CoreOptions = { onWarning }
const parseOptions: ParseOptions = { strict: true }
const referencesOptions: ReferencesOptions = { partials: {} }

export const parsed: Record<string, unknown>[] = [
	parseCore(document, coreOptions),
	parse(document, parseOptions),
	parseReferences(document, referencesOptions),
]
export const positions: LimaOutline = outline(document)
export const error: Error = new LimaError({ code: 'DUPLICATE_KEY', message: 'Duplicate key' })
