// Which files a run checks. An explicit file is checked whatever its extension, and a directory is walked for Markdown
// files, as yamllint selects its files. No pattern is expanded and no ignore file is read.
import type { Stats } from 'node:fs'
import { lstat, readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { UsageError } from './arguments.ts'

export interface SelectedFile {
	/** The absolute path, which names a file once however the arguments spell it. */
	readonly path: string
	/** The path from the working directory, as the output names the file. */
	readonly name: string
}

/** Says that a path could not be checked, which leaves the run incomplete. */
export type ReportProblem = (path: string, reason: string) => void

// Without the u flag, i folds the ASCII letters only.
const MARKDOWN = /\.(?:md|markdown|mdx)$/i
const PRUNED = new Set(['.git', 'node_modules'])

/** A path with `/` between its parts on every platform, as an annotation names a file and as the output is ordered. */
export const withSlashes = (path: string): string => sep === '/' ? path : path.replaceAll(sep, '/')

/** The path from the working directory, or `.` for the working directory itself. */
const fromWorkingDirectory = (path: string): string => relative(process.cwd(), path) || '.'

export const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/**
 * What an explicit path names, without following a symbolic link or a junction: the entry of the path, or that of
 * the first link on the way to it. The way starts at the working directory, which is where the user stands whatever
 * leads there, or at the root of the path where no relative path leads to it, as to another drive.
 */
async function explicitEntry(path: string): Promise<Stats> {
	const way = relative(process.cwd(), path)
	let current = isAbsolute(way) ? parse(path).root : process.cwd()
	let entry = await stat(current)
	for (const part of relative(current, path).split(sep).filter(part => part !== '')) {
		current = join(current, part)
		entry = await lstat(current)
		if (entry.isSymbolicLink()) break
	}
	return entry
}

async function walk(directory: string, selected: Set<string>, problem: ReportProblem): Promise<void> {
	let entries
	try {
		entries = await readdir(directory, { withFileTypes: true })
	} catch (error) {
		problem(fromWorkingDirectory(directory), reasonOf(error))
		return
	}
	for (const entry of entries) {
		const path = join(directory, entry.name)
		// A symbolic link or a junction is neither a directory nor a file here, so the walk passes it by.
		if (entry.isDirectory()) {
			if (!PRUNED.has(entry.name)) await walk(path, selected, problem)
		} else if (entry.isFile() && MARKDOWN.test(entry.name)) selected.add(path)
	}
}

/**
 * The files that the paths of a command line select, each once, in the order of their names by code units. A path
 * that does not exist is a usage error. Any other path that cannot be checked is reported as a problem.
 */
export async function selectFiles(paths: readonly string[], problem: ReportProblem): Promise<SelectedFile[]> {
	const selected = new Set<string>()
	for (const argument of paths) {
		const path = resolve(argument)
		let entry
		try {
			entry = await explicitEntry(path)
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException
			if (code === 'ENOENT' || code === 'ENOTDIR')
				throw new UsageError(`${JSON.stringify(argument)} does not exist. A path is a file or a directory, and a directory is walked recursively: no pattern is expanded`)
			problem(argument, reasonOf(error))
			continue
		}
		if (entry.isSymbolicLink()) problem(argument, 'is or passes through a symbolic link, which is not supported')
		else if (entry.isDirectory()) await walk(path, selected, problem)
		else if (entry.isFile()) selected.add(path)
		else problem(argument, 'is neither a file nor a directory')
	}
	return [...selected]
		.map(path => ({ path, name: fromWorkingDirectory(path) }))
		.sort((a, b) => withSlashes(a.name) < withSlashes(b.name) ? -1 : 1)
}
