// Which files a run checks. An explicit file is checked whatever its extension, and a directory is walked for Markdown
// files, as yamllint selects its files. No pattern is expanded and no ignore file is read.
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { UsageError } from './arguments.ts'

export interface SelectedFile {
	/**
	 * The real path: where the file is, without a link on the way and in the spelling of the file system. It names a
	 * file once however the arguments reach it.
	 */
	readonly path: string
	/** The path that the output names the file by: the way the arguments reach it, from the working directory. */
	readonly name: string
}

/** Says that a path could not be checked, which leaves the run incomplete. */
export type ReportProblem = (path: string, reason: string) => void

// Without the u flag, i folds the ASCII letters only.
const MARKDOWN = /\.(?:md|markdown|mdx)$/i
const PRUNED = new Set(['.git', 'node_modules'])

/** A path with `/` between its parts on every platform, as an annotation names a file and as the output is ordered. */
export const withSlashes = (path: string): string => sep === '/' ? path : path.replaceAll(sep, '/')

/** The order of the output: by the paths with `/`, by code units. */
export function inOutputOrder(a: string, b: string): number {
	const [first, second] = [withSlashes(a), withSlashes(b)]
	return first < second ? -1 : first > second ? 1 : 0
}

/** The path from the working directory, or `.` for the working directory itself. */
const fromWorkingDirectory = (path: string): string => relative(process.cwd(), path) || '.'

export const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

interface Entry {
	/** The name as the bytes that the file system has: decoded, a name that is not UTF-8 would be another name. */
	readonly name: Buffer
	/** What the entry itself is. A symbolic link or a junction is neither a directory nor a file. */
	readonly kind: 'directory' | 'file' | 'other'
}

const kindOf = (entry: { isDirectory(): boolean; isFile(): boolean }): Entry['kind'] =>
	entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'

async function entriesOf(directory: string): Promise<Entry[]> {
	const listed: ({ name: Buffer; isDirectory(): boolean; isFile(): boolean } | Buffer)[] =
		await readdir(directory, { withFileTypes: true, encoding: 'buffer' })
	// Bun 1.4.5 answers this call with the names alone. There each entry is asked what it is, and lstat does not follow
	// a link either.
	return Promise.all(listed.map(async entry => Buffer.isBuffer(entry)
		? { name: entry, kind: kindOf(await lstat(Buffer.concat([Buffer.from(directory + sep), entry]))) }
		: { name: entry.name, kind: kindOf(entry) }))
}

/**
 * Select the Markdown files below a directory. It is read by its real path and named by the path that led to it. A
 * link is passed by: the walk ends, and it stays in the tree that a path names.
 */
async function walk(directory: string, name: string, select: (path: string, name: string) => void,
	problem: ReportProblem): Promise<void> {
	let entries
	try {
		entries = await entriesOf(directory)
	} catch (error) {
		problem(name, reasonOf(error))
		return
	}
	for (const entry of entries) {
		const text = entry.name.toString('utf8')
		const wanted = entry.kind === 'directory' ? !PRUNED.has(text) : entry.kind === 'file' && MARKDOWN.test(text)
		if (!wanted) continue
		// The text of a name that is not UTF-8 names no entry: it shows which one is meant, beside its bytes.
		if (!Buffer.from(text, 'utf8').equals(entry.name)) {
			const bytes = Array.from(entry.name, byte => byte.toString(16).padStart(2, '0')).join(' ')
			problem(join(name, text), `has a name that is not valid UTF-8: bytes ${bytes}`)
		} else if (entry.kind === 'directory') await walk(join(directory, text), join(name, text), select, problem)
		else select(join(directory, text), join(name, text))
	}
}

/**
 * The name of a path of the command line in the output: the path from the working directory, without `.` and `..`.
 * Where a `..` follows a link, the spelling leads elsewhere than the system does, and the entry is named by where it
 * is.
 */
async function nameOf(argument: string, real: string): Promise<string> {
	const spelled = resolve(argument)
	const sameEntry = await realpath(spelled).then(path => path === real, () => false)
	return fromWorkingDirectory(sameEntry ? spelled : real)
}

/**
 * The files that the paths of a command line select, each once, in the order of the output. A path that names nothing
 * is a usage error. Any other path that cannot be checked is reported as a problem.
 */
export async function selectFiles(paths: readonly string[], problem: ReportProblem): Promise<SelectedFile[]> {
	const nothing = (argument: string) => new UsageError(`${JSON.stringify(argument)} names no file or directory. ` +
		'A path is a file or a directory, and a directory is walked recursively: no pattern is expanded')
	// Every path is found before a directory is read, so that a usage error is all that such a run says.
	const found = []
	for (const argument of paths) {
		let real, entry
		try {
			// The path goes to the system as it was typed, which resolves its `..`, a separator at its end and its links.
			// This realpath is fs.realpath.native, and its answer is the identity of the entry.
			real = await realpath(argument)
			entry = await stat(real)
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException
			if (code === 'ENOENT' || code === 'ENOTDIR') throw nothing(argument)
			problem(argument, reasonOf(error))
			continue
		}
		// A separator at the end asks for a directory. POSIX refuses another entry itself. On Windows, Node resolves a
		// path by its spelling before the system sees it (path.toNamespacedPath), and the separator with it.
		if ((argument.endsWith(sep) || argument.endsWith('/')) && !entry.isDirectory()) throw nothing(argument)
		found.push({ real, entry, name: await nameOf(argument, real) })
	}

	// A file that several paths reach has the first of their names in the order of the output, whatever the order of
	// the arguments: a link and what it leads to, or two spellings where the file system knows no case.
	const selected = new Map<string, string>()
	const select = (path: string, name: string) => {
		const known = selected.get(path)
		if (known === undefined || inOutputOrder(name, known) < 0) selected.set(path, name)
	}
	for (const { real, entry, name } of found) {
		if (entry.isDirectory()) await walk(real, name, select, problem)
		else if (entry.isFile()) select(real, name)
		else problem(name, 'is neither a file nor a directory')
	}
	return [...selected].map(([path, name]) => ({ path, name })).sort((a, b) => inOutputOrder(a.name, b.name))
}
