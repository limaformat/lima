import { CoreWriteError, inspectCore, LimaError, outline, parse, parseCore, parseReferences, splitFrontMatter } from '@limaformat/lima'
import type { CoreInspection, CoreOptions, Diagnostic, FrontMatterFinding, FrontMatterSplit, InspectedDiagnostic, InspectedKey, InspectedScalar, LimaOutline, ParseOptions, ReferencesOptions, SourcePosition, SourceSpan } from '@limaformat/lima'
import { limaEngine, type LimaEngine } from '@limaformat/lima/gray-matter'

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

export class ReaderError extends LimaError {
	static override [Symbol.hasInstance](value: unknown): boolean {
		return super[Symbol.hasInstance](value)
	}
}

export class WriterError extends CoreWriteError {
	static override [Symbol.hasInstance](value: unknown): boolean {
		return super[Symbol.hasInstance](value)
	}
}

export const split: FrontMatterSplit = splitFrontMatter('---\n' + document + '\n---\n')
export const finding: FrontMatterFinding | undefined = split.kind === 'malformed' ? split.finding : undefined
export const inspection: CoreInspection<{ title: string }> = inspectCore<{ title: string }>(document)
export const title: string | undefined = inspection.value?.title
const diagnostic: InspectedDiagnostic | undefined = inspection.diagnostics[0]
export const warning: Diagnostic | undefined = diagnostic
export const place: SourcePosition | 'document' | undefined = diagnostic?.position
export const detail: string | undefined = diagnostic?.detail
const scalar: InspectedScalar | undefined = inspection.scalars[0]
export const span: SourceSpan | undefined = scalar?.span
const key: InspectedKey | undefined = inspection.keys[0]
export const keySpan: SourceSpan | undefined = key?.span
export const engine: LimaEngine = limaEngine({ mode: 'references', partials: {}, strict: true, onWarning })
export const frontMatter: string = engine.stringify(engine.parse('\n' + document))
