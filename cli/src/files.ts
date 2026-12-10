// Which files a run checks. An explicit file is checked whatever its extension, and a directory is walked for Markdown
// files, as yamllint selects its files. No pattern is expanded and no ignore file is read.
import type { Dirent } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import systemPath, { join, resolve, sep, type PlatformPath } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { UsageError } from './arguments.ts'

export interface SelectedFile {
	/**
	 * The real path: where the file is, without a link on the way and in the spelling of the file system. It names a
	 * file once however the arguments reach it.
	 */
	readonly path: string
	/**
	 * The absolute path as the arguments reach the file: a path of the command line as it was typed, and below it the
	 * names that a walk finds. The Agent Skills profile reads the name of the file and of its directory from it.
	 */
	readonly reached: string
	/** The path that the output names the file by: `reached` from the working directory. */
	readonly name: string
}

/** A path or a name as the system has it: bytes on POSIX, and on Windows UTF-16, which a string holds. */
export type SystemName = Buffer | string

/**
 * Says that an entry could not be checked, which leaves the run incomplete. `path` names the entry in the output. A
 * name that is not text shows there as a path that other such names can show as too: `name` is then the name as the
 * system has it.
 */
export type ReportProblem = (path: string, reason: string, name?: SystemName) => void

// Without the u flag, i folds the ASCII letters only.
const MARKDOWN = /\.(?:md|markdown|mdx)$/i
const PRUNED = new Set(['.git', 'node_modules'])

/** A path with `/` between its parts on every platform, as an annotation names a file and as the output is ordered. */
export const withSlashes = (path: string): string => sep === '/' ? path : path.replaceAll(sep, '/')

export const byCodeUnits = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

/** The order of the output: by the paths with `/`, by code units. */
export const inOutputOrder = (a: string, b: string): number => byCodeUnits(withSlashes(a), withSlashes(b))

/**
 * The order of the files and of the paths to one file: by name in the order of the output, then by the path that
 * reached it, by code units. Where the file system knows no case, two paths to one file can have one name: on Windows,
 * `..\DEMO\SKILL.md` and `SKILL.md` from `C:\work\demo`. The path that the Agent Skills profile reads is then the same
 * whatever the order of the arguments.
 */
const filesInOutputOrder = (a: SelectedFile, b: SelectedFile): number =>
	inOutputOrder(a.name, b.name) || byCodeUnits(a.reached, b.reached)

/**
 * The path that the output names an entry by: the path that reached it, from a working directory, or `.` for the
 * working directory itself. Where the file system knows no case, the name does not keep how the path was typed: on
 * Windows, `C:\work\DEMO\SKILL.md` is `SKILL.md` from `C:\work\demo`. A test gives the paths of another system.
 */
export const nameFrom = (workingDirectory: string, reached: string, { relative }: Pick<PlatformPath, 'relative'> = systemPath): string =>
	relative(workingDirectory, reached) || '.'

const fromWorkingDirectory = (reached: string): string => nameFrom(process.cwd(), reached)

export const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

// Only a path that is Unicode text is opened: the text of anything else would name another entry. Bytes are text where
// they are UTF-8, and UTF-16 is where it is well-formed, without a lone surrogate. A path that is not text is reported
// with what the system has for it and not checked, in two places: the real path of a path of the command line, and a
// name in a walk.
const isText = (name: SystemName): boolean =>
	typeof name === 'string' ? name.isWellFormed() : Buffer.from(name.toString('utf8'), 'utf8').equals(name)
/** A name as text. Where the name is not text, U+FFFD stands for each part of it that is none. */
const textOf = (name: SystemName): string => typeof name === 'string' ? name.toWellFormed() : name.toString('utf8')
const inHex = (units: Iterable<number>, digits: number): string =>
	Array.from(units, unit => unit.toString(16).padStart(digits, '0')).join(' ')
const notText = (what: string, name: SystemName): string => typeof name === 'string'
	? `${what} that is not well-formed UTF-16: code units ${inHex(name.split('').map(unit => unit.charCodeAt(0)), 4)}`
	: `${what} that is not valid UTF-8: bytes ${inHex(name, 2)}`

// On Windows a name is read as a string, never as bytes: a name has no bytes there, and the ones that a runtime makes
// of it need not be UTF-8.
const WINDOWS = process.platform === 'win32'
const realPathOf = (path: string): Promise<SystemName> => WINDOWS ? realpath(path) : realpath(path, { encoding: 'buffer' })

/** What a listing says an entry is. */
type EntryType = Pick<Dirent, 'isBlockDevice' | 'isCharacterDevice' | 'isDirectory' | 'isFIFO' | 'isFile' | 'isSocket' | 'isSymbolicLink'>

/** An entry as a directory lists it: its name as the system has it, and its type. */
export interface ListedEntry {
	readonly name: SystemName
	readonly type: EntryType
}

/**
 * How the entries of a directory are listed. A test lists them as a file system without types does, and as Windows
 * does.
 */
export type ListEntries = (directory: string) => Promise<ListedEntry[]>

// The bytes of the names on POSIX: Node gives them as buffers. Bun 1.4.5 gives no types with buffers, and with latin1
// it gives each byte of a name as one character.
const listEntries: ListEntries = async directory => {
	if (WINDOWS) return (await readdir(directory, { withFileTypes: true })).map(entry => ({ name: entry.name, type: entry }))
	if (process.versions.bun === undefined)
		return (await readdir(directory, { withFileTypes: true, encoding: 'buffer' })).map(entry => ({ name: entry.name, type: entry }))
	return (await readdir(directory, { withFileTypes: true, encoding: 'latin1' })).map(entry => ({ name: Buffer.from(entry.name, 'latin1'), type: entry }))
}

/**
 * What an entry is: a directory, a file, or neither, as a symbolic link or a junction is. Where the file system lists
 * an entry without a type, the entry is asked itself, and lstat follows no link either.
 */
async function kindOf(directory: string, { name, type }: ListedEntry): Promise<'directory' | 'file' | 'other'> {
	const typed = type.isDirectory() || type.isFile() || type.isSymbolicLink() || type.isBlockDevice()
		|| type.isCharacterDevice() || type.isFIFO() || type.isSocket()
	const entry = typed ? type
		: await lstat(typeof name === 'string' ? join(directory, name) : Buffer.concat([Buffer.from(directory + sep), name]))
	return entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'
}

/**
 * Select the Markdown files below a directory. It is read by its real path, and its entries are reached by the path
 * that reached it. A link is passed by: the walk ends, and it stays in the tree that a path names.
 */
async function walk(directory: string, reached: string, select: (path: string, reached: string) => void,
	problem: ReportProblem, list: ListEntries): Promise<void> {
	let entries
	try {
		entries = await list(directory)
	} catch (error) {
		problem(fromWorkingDirectory(reached), reasonOf(error))
		return
	}
	for (const entry of entries) {
		// The text of a name that is not text names no entry: it shows which one is meant, beside what the system has.
		const text = textOf(entry.name)
		// Neither a directory of such a name is checked nor a file of it.
		if (PRUNED.has(text)) continue
		let kind
		try {
			kind = await kindOf(directory, entry)
		} catch (error) {
			// An entry that cannot be asked is left out, and the others of its directory are checked.
			problem(fromWorkingDirectory(join(reached, text)), reasonOf(error))
			continue
		}
		if (kind === 'other' || kind === 'file' && !MARKDOWN.test(text)) continue
		if (!isText(entry.name)) problem(fromWorkingDirectory(join(reached, text)), notText('has a name', entry.name), entry.name)
		else if (kind === 'directory') await walk(join(directory, text), join(reached, text), select, problem, list)
		else select(join(directory, text), join(reached, text))
	}
}

/**
 * The absolute path by which a path of the command line reaches its entry: the path as it was typed, without `.` and
 * `..`. Where a `..` follows a link, the spelling leads elsewhere than the system does, and the entry is reached by
 * where it is.
 */
async function reachedBy(argument: string, real: SystemName): Promise<string> {
	const spelled = resolve(argument)
	const sameEntry = await realPathOf(spelled).then(found => isDeepStrictEqual(found, real), () => false)
	return sameEntry ? spelled : textOf(real)
}

/**
 * The files that the paths of a command line select, each once, in the order of the output. A path that names nothing
 * is a usage error. Any other path that cannot be checked is reported as a problem.
 */
export async function selectFiles(paths: readonly string[], problem: ReportProblem,
	list: ListEntries = listEntries): Promise<SelectedFile[]> {
	const nothing = (argument: string) => new UsageError(`${JSON.stringify(argument)} names no file or directory. ` +
		'A path is a file or a directory, and a directory is walked recursively: no pattern is expanded')
	// Every path is found before a directory is read, so that a usage error is all that such a run says.
	const found = []
	for (const argument of paths) {
		// A path that cannot be checked is named from the working directory, as a walk names what it finds. Where a `..`
		// follows a link, the spelling leads elsewhere than the system does, so a path with a `..` is named as it was typed.
		const name = withSlashes(argument).split('/').includes('..') ? argument : fromWorkingDirectory(resolve(argument))
		let real, entry
		try {
			// The path goes to the system as it was typed, which resolves its `..`, a separator at its end and its links.
			// This realpath is fs.realpath.native, and its answer is the identity of the entry.
			real = await realPathOf(argument)
			if (!isText(real)) {
				problem(name, notText('leads to a path', real))
				continue
			}
			entry = await stat(textOf(real))
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException
			if (code === 'ENOENT' || code === 'ENOTDIR') throw nothing(argument)
			problem(name, reasonOf(error))
			continue
		}
		// A separator at the end asks for a directory. POSIX refuses another entry itself. On Windows, Node resolves a
		// path by its spelling before the system sees it (path.toNamespacedPath), and the separator with it.
		if ((argument.endsWith(sep) || argument.endsWith('/')) && !entry.isDirectory()) throw nothing(argument)
		found.push({ real: textOf(real), entry, reached: await reachedBy(argument, real) })
	}

	const selection = eachFileOnce()
	const select = (path: string, reached: string) => selection.add({ path, reached, name: fromWorkingDirectory(reached) })
	for (const { real, entry, reached } of found) {
		if (entry.isDirectory()) await walk(real, reached, select, problem, list)
		else if (entry.isFile()) select(real, reached)
		else problem(fromWorkingDirectory(reached), 'is neither a file nor a directory')
	}
	return selection.files()
}

/**
 * Each file once, in the order of the output. A file that several paths reach is the file of the path that is the
 * first in that order, whatever the order of the arguments: a link and what it leads to, or two spellings where the
 * file system knows no case. A file is chosen as it is added, so that the paths that reach it are not all held. A test
 * gives the paths of another system.
 */
export function eachFileOnce(): { add: (file: SelectedFile) => void, files: () => SelectedFile[] } {
	const selected = new Map<string, SelectedFile>()
	return {
		add: file => {
			const known = selected.get(file.path)
			if (known === undefined || filesInOutputOrder(file, known) < 0) selected.set(file.path, file)
		},
		files: () => [...selected.values()].sort(filesInOutputOrder),
	}
}
