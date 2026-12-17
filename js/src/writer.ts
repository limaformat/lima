import { argumentError } from './api.ts'
import { white } from './chars.ts'
import { brandError, hasErrorBrand } from './error-brand.ts'
import { isKeyInitialCodePoint, isValidUnquotedKey } from './key-grammar.ts'
import { DEPTH, DOCUMENT_BYTES, KEY_LENGTH, STRING_LENGTH, TOP_ENTRIES, tooLong } from './limits.ts'
import { enumerableKeys, hasMappingPrototype, instantMilliseconds } from './partials.ts'
import { floatText } from './scalars.ts'

const coreNumbers = new WeakSet<object>()

export class CoreNumber {
	readonly kind: 'int' | 'float'
	readonly value: number

	constructor(kind: 'int' | 'float', value: number) {
		this.kind = kind
		this.value = value
		coreNumbers.add(this)
		Object.freeze(this)
	}
}

type Path = readonly (string | number)[]

const coreWriteErrorBrand = Symbol.for('@limaformat/lima/CoreWriteError')

export class CoreWriteError extends Error {
	readonly code: 'INVALID_VALUE' | 'RESOURCE_LIMIT'
	readonly path: Path

	static [Symbol.hasInstance](value: unknown): boolean {
		// Only CoreWriteError accepts the brand across copies of this version. Subclasses check their own prototype.
		return this === CoreWriteError && hasErrorBrand(value, coreWriteErrorBrand) ||
			Function.prototype[Symbol.hasInstance].call(this, value)
	}

	constructor(code: CoreWriteError['code'], message: string, path: Path) {
		super(message)
		this.name = 'CoreWriteError'
		this.code = code
		this.path = path
		brandError(this, coreWriteErrorBrand)
	}
}

function invalid(path: Path, message: string): never {
	throw new CoreWriteError('INVALID_VALUE', message, path)
}

function limit(path: Path, quantity: string, maximum: number): never {
	throw new CoreWriteError('RESOURCE_LIMIT', `${quantity} exceeds ${maximum}`, path)
}

function checkText(text: string, path: Path, quantity: string, maximum: number): void {
	if (!text.isWellFormed()) invalid(path, `${quantity} contains an unpaired surrogate`)
	if (tooLong(text, maximum)) limit(path, quantity, maximum)
}

const escaped = /[\x00-\x1f\x7f-\xa0\u2028\u2029\ufeff\ufffe\uffff]/u
const quoted = new RegExp(`["\\\\]|${escaped.source}`, 'gu')
const shortEscape: Record<string, string> = {
	'"': '\\"', '\\': '\\\\', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r',
}
const reservedWords = new Set(['y', 'n', 'yes', 'no', 'on', 'off', 'true', 'false', 'null'].flatMap(word =>
	[word, word[0].toUpperCase() + word.slice(1), word.toUpperCase()]))

function plain(text: string): boolean {
	const initial = text.codePointAt(0)
	if (initial === undefined || initial !== 36 &&
		(!isKeyInitialCodePoint(initial) || initial >= 48 && initial <= 57)) return false
	if (escaped.test(text) || white(text, text.length - 1) || text.includes(': ') || text.endsWith(':') ||
		reservedWords.has(text)) return false
	for (let i = text.indexOf('#'); i >= 0; i = text.indexOf('#', i + 1))
		if (white(text, i - 1)) return false
	return true
}

function quote(text: string): string {
	return `"${text.replace(quoted, char => shortEscape[char] ?? `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)}"`
}

function literal(text: string): { header: string; lines: string[] } | undefined {
	if (!text.includes('\n')) return
	const clip = text.endsWith('\n')
	const lines = (clip ? text.slice(0, -1) : text).split('\n')
	if (!lines.at(-1) || lines.find(line => line !== '')?.startsWith(' ') ||
		lines.some(line => escaped.test(line) || line.endsWith(' ') || line.startsWith('^^'))) return
	return { header: clip ? '|' : '|-', lines }
}

function writeNumber(kind: unknown, value: unknown, path: Path): string {
	if (typeof value === 'number') {
		if (kind === 'int' && Number.isSafeInteger(value)) return String(value)
		if (kind === 'float' && Number.isFinite(value)) {
			const text = floatText(value)
			return /[.e]/.test(text) ? text : `${text}.0`
		}
	}
	return invalid(path, 'expected a safe integer or finite float of the supplied kind')
}

const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size')!.get!

function mapSizeOf(value: object): number | undefined {
	try { return mapSize.call(value) }
	catch { return undefined }
}

const nonASCII = /[^\x00-\x7f]/

function lineBytes(text: string): number {
	if (!nonASCII.test(text)) return text.length + 1
	let bytes = 1 // The final LF.
	for (let i = 0; i < text.length; i++) {
		const cp = text.codePointAt(i)!
		if (cp >= 0x10000) {
			bytes += 4
			i++
		} else bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : 3
	}
	return bytes
}

function writeInstant(milliseconds: number, path: Path): string {
	const date = new Date(milliseconds)
	const year = date.getUTCFullYear()
	if (!(year >= 1 && year <= 9999) || milliseconds % 1000 !== 0)
		invalid(path, 'expected a valid whole-second instant in UTC years 0001–9999')
	const text = date.toISOString()
	return text.endsWith('T00:00:00.000Z') ? text.slice(0, 10) : `${text.slice(0, 19)}Z`
}

function dataValue(parent: object, key: string, path: Path): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(parent, key)
	if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalid(path, 'expected an own data element')
	return descriptor.value
}

function stringKeys(keys: unknown[], path: Path): string[] {
	if (keys.some(key => typeof key !== 'string')) invalid(path, 'mapping key must be a string')
	return keys as string[]
}

class Writer {
	private readonly lines: string[] = []
	private readonly active = new Set<object>()
	// Only successful visits pop their member, so a thrown error keeps its path.
	private readonly path: (string | number)[] = []
	private bytes = 0

	write(root: object, size: number | undefined): string {
		const ownKeys = size === undefined ? enumerableKeys(root) : undefined
		if ((size ?? ownKeys!.length) > TOP_ENTRIES) limit([], 'top-level entries', TOP_ENTRIES)
		this.active.add(root)
		const keys = stringKeys(ownKeys ?? Array.from(Map.prototype.keys.call(root)), [])
		this.mapping(root, keys, '', '', size !== undefined)
		return this.lines.join('')
	}

	private line(text: string): void {
		this.bytes += lineBytes(text)
		if (this.bytes > DOCUMENT_BYTES) limit([], 'document bytes', DOCUMENT_BYTES)
		this.lines.push(`${text}\n`)
	}

	private checkContainer(value: object, directSequence: boolean): void {
		if (directSequence) invalid(this.path, 'direct sequence element is a sequence')
		if (this.active.has(value)) invalid(this.path, 'cyclic value')
		if (this.path.length > DEPTH) limit(this.path, 'container depth', DEPTH)
	}

	private mapping(value: object, keys: string[], padding: string, first: string, map: boolean): void {
		const { path } = this
		for (const key of keys) {
			checkText(key, path, 'mapping key length', KEY_LENGTH)
			path.push(key)
			// §13 step 5.8. A key that holds a slash stays quoted: its canonical bytes are frozen within Lima 2.x.
			const spelling = plain(key) && isValidUnquotedKey(key) && !key.includes('/') ? key : quote(key)
			const child = map ? Map.prototype.get.call(value, key) : dataValue(value, key, path)
			this.value(child, padding, `${first || padding}${spelling}:`, false)
			path.pop()
			first = ''
		}
	}

	private sequence(value: unknown[], padding: string, prefix: string): void {
		const { path } = this
		if (Object.getOwnPropertySymbols(value).some(key => Object.prototype.propertyIsEnumerable.call(value, key)))
			invalid(path, 'sequence has an enumerable symbol property')
		const length = dataValue(value, 'length', path) as number
		if (length === 0) {
			this.line(`${prefix} []`)
			return
		}
		this.line(prefix)
		const itemPadding = padding + '  '
		const item = itemPadding + '-'
		for (let i = 0; i < length; i++) {
			path.push(i)
			this.value(dataValue(value, String(i), path), itemPadding, item, true)
			path.pop()
		}
	}

	private value(value: unknown, padding: string, prefix: string, inSequence: boolean): void {
		const { path } = this
		if (typeof value === 'string') {
			checkText(value, path, 'string length', STRING_LENGTH)
			const body = inSequence ? undefined : literal(value)
			if (body) {
				this.line(`${prefix} ${body.header}`)
				const bodyPadding = padding + '  '
				for (const line of body.lines) this.line(line === '' ? '' : bodyPadding + line)
			} else this.line(`${prefix} ${plain(value) ? value : quote(value)}`)
			return
		}
		if (value === null || typeof value === 'boolean') {
			this.line(`${prefix} ${String(value)}`)
			return
		}
		if (typeof value === 'number') {
			this.line(`${prefix} ${writeNumber(Number.isSafeInteger(value) ? 'int' : 'float', value, path)}`)
			return
		}
		if (typeof value !== 'object') invalid(path, 'unrepresentable value')
		if (coreNumbers.has(value)) {
			if (Object.getPrototypeOf(value) !== CoreNumber.prototype) invalid(path, 'unrepresentable value')
			const number = value as CoreNumber
			this.line(`${prefix} ${writeNumber(number.kind, number.value, path)}`)
			return
		}
		const array = Array.isArray(value)
		if (!array && value instanceof Date) {
			const milliseconds = instantMilliseconds(value)
			if (milliseconds === undefined) invalid(path, 'unrepresentable value')
			this.line(`${prefix} ${writeInstant(milliseconds, path)}`)
			return
		}
		const map = !array && value instanceof Map
		if (!array && (map ? mapSizeOf(value) === undefined : !hasMappingPrototype(value)))
			invalid(path, 'unrepresentable value')
		this.checkContainer(value, inSequence && array)
		this.active.add(value)
		if (array) this.sequence(value, padding, prefix)
		else {
			const keys = stringKeys(map ? Array.from(Map.prototype.keys.call(value)) : enumerableKeys(value), path)
			if (keys.length === 0) this.line(`${prefix} {}`)
			else {
				if (!inSequence) this.line(prefix)
				this.mapping(value, keys, padding + '  ', inSequence ? `${prefix} ` : '', map)
			}
		}
		this.active.delete(value)
	}
}

/** Write an ordered mapping as canonical strict Core (§13). */
export function stringifyCore(value: Record<string, unknown> | ReadonlyMap<string, unknown>): string {
	if (arguments.length !== 1 || value === null || typeof value !== 'object' ||
		Array.isArray(value) || coreNumbers.has(value) || value instanceof Date)
		throw argumentError('stringifyCore requires one mapping argument')
	const map = value instanceof Map
	const size = map ? mapSizeOf(value) : undefined
	if (map ? size === undefined : !hasMappingPrototype(value))
		throw argumentError('stringifyCore requires one mapping argument')
	return new Writer().write(value, size)
}
