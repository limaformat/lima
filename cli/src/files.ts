// Which files a run checks. An explicit file is checked whatever its extension, and a directory is walked for Markdown
// files, as yamllint selects its files. No pattern is expanded and no ignore file is read.
import type { Dirent } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import systemPath, { join, resolve, sep, type PlatformPath } from 'node:path'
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

/** Says that a path could not be checked, which leaves the run incomplete. */
export type ReportProblem = (path: string, reason: string) => void

// Without the u flag, i folds the ASCII letters only.
const MARKDOWN = /\.(?:md|markdown|mdx)$/i
const PRUNED = new Set(['.git', 'node_modules'])

/** A path with `/` between its parts on every platform, as an annotation names a file and as the output is ordered. */
export const withSlashes = (path: string): string => sep === '/' ? path : path.replaceAll(sep, '/')

export const byCodeUnits = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

/** The order of the output: by the paths with `/`, by code units. */
export const inOutputOrder = (a: string, b: string): number => byCodeUnits(withSlashes(a), withSlashes(b))

/**
 * The path that the output names an entry by: the path that reached it, from a working directory, or `.` for the
 * working directory itself. Where the file system knows no case, the name does not keep how the path was typed: on
 * Windows, `C:\work\DEMO\SKILL.md` is `SKILL.md` from `C:\work\demo`. A test gives the paths of another system.
 */
export const nameFrom = (workingDirectory: string, reached: string, { relative }: Pick<PlatformPath, 'relative'> = systemPath): string =>
	relative(workingDirectory, reached) || '.'

const fromWorkingDirectory = (reached: string): string => nameFrom(process.cwd(), reached)

export const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

// Only a path that is UTF-8 is opened: the text of other bytes would name another entry. Such a path is reported with
// its bytes and not checked, in two places: the real path of a path of the command line, and a name in a walk.
const isUtf8 = (bytes: Buffer): boolean => Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)
const notUtf8 = (what: string, bytes: Buffer): string =>
	`${what} that is not valid UTF-8: bytes ${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join(' ')}`

/** What a listing says an entry is. */
type EntryType = Pick<Dirent, 'isBlockDevice' | 'isCharacterDevice' | 'isDirectory' | 'isFIFO' | 'isFile' | 'isSocket' | 'isSymbolicLink'>

/** An entry as a directory lists it: its name as the bytes that the file system has, and its type. */
export interface ListedEntry {
	readonly name: Buffer
	readonly type: EntryType
}

/** How the entries of a directory are listed. A test lists them as a file system without types does. */
export type ListEntries = (directory: string) => Promise<ListedEntry[]>

// Node gives the names as buffers. Bun 1.4.5 gives no types with them, and with latin1 it gives each byte of a name as
// one character.
const listEntries: ListEntries = async directory => process.versions.bun === undefined
	? (await readdir(directory, { withFileTypes: true, encoding: 'buffer' })).map(entry => ({ name: entry.name, type: entry }))
	: (await readdir(directory, { withFileTypes: true, encoding: 'latin1' })).map(entry => ({ name: Buffer.from(entry.name, 'latin1'), type: entry }))

/**
 * What an entry is: a directory, a file, or neither, as a symbolic link or a junction is. Where the file system lists
 * an entry without a type, the entry is asked itself, and lstat follows no link either.
 */
async function kindOf(directory: string, { name, type }: ListedEntry): Promise<'directory' | 'file' | 'other'> {
	const typed = type.isDirectory() || type.isFile() || type.isSymbolicLink() || type.isBlockDevice()
		|| type.isCharacterDevice() || type.isFIFO() || type.isSocket()
	const entry = typed ? type : await lstat(Buffer.concat([Buffer.from(directory + sep), name]))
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
		// The text of a name that is not UTF-8 names no entry: it shows which one is meant, beside its bytes.
		const text = entry.name.toString('utf8')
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
		if (!isUtf8(entry.name)) problem(fromWorkingDirectory(join(reached, text)), notUtf8('has a name', entry.name))
		else if (kind === 'directory') await walk(join(directory, text), join(reached, text), select, problem, list)
		else select(join(directory, text), join(reached, text))
	}
}

/**
 * The absolute path by which a path of the command line reaches its entry: the path as it was typed, without `.` and
 * `..`. Where a `..` follows a link, the spelling leads elsewhere than the system does, and the entry is reached by
 * where it is.
 */
async function reachedBy(argument: string, real: Buffer): Promise<string> {
	const spelled = resolve(argument)
	const sameEntry = await realpath(spelled, { encoding: 'buffer' }).then(found => found.equals(real), () => false)
	return sameEntry ? spelled : real.toString('utf8')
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
		let real, entry
		try {
			// The path goes to the system as it was typed, which resolves its `..`, a separator at its end and its links.
			// This realpath is fs.realpath.native, and its answer is the identity of the entry.
			real = await realpath(argument, { encoding: 'buffer' })
			if (!isUtf8(real)) {
				problem(argument, notUtf8('leads to a path', real))
				continue
			}
			entry = await stat(real.toString('utf8'))
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException
			if (code === 'ENOENT' || code === 'ENOTDIR') throw nothing(argument)
			problem(argument, reasonOf(error))
			continue
		}
		// A separator at the end asks for a directory. POSIX refuses another entry itself. On Windows, Node resolves a
		// path by its spelling before the system sees it (path.toNamespacedPath), and the separator with it.
		if ((argument.endsWith(sep) || argument.endsWith('/')) && !entry.isDirectory()) throw nothing(argument)
		found.push({ real: real.toString('utf8'), entry, reached: await reachedBy(argument, real) })
	}

	// A file that several paths reach is the file of the path whose name is the first in the order of the output,
	// whatever the order of the arguments: a link and what it leads to, or two spellings where the file system knows
	// no case.
	const selected = new Map<string, SelectedFile>()
	const select = (path: string, reached: string) => {
		const file = { path, reached, name: fromWorkingDirectory(reached) }
		const known = selected.get(path)
		if (known === undefined || inOutputOrder(file.name, known.name) < 0) selected.set(path, file)
	}
	for (const { real, entry, reached } of found) {
		if (entry.isDirectory()) await walk(real, reached, select, problem, list)
		else if (entry.isFile()) select(real, reached)
		else problem(fromWorkingDirectory(reached), 'is neither a file nor a directory')
	}
	return [...selected.values()].sort((a, b) => inOutputOrder(a.name, b.name))
}
