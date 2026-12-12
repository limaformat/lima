// What the tests share: they run the built command as a process, on files in a directory of their own. The runtime of
// the command is the one that runs the test, so `bun run test` drives it under Bun and `bun run test:node` under Node.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'

/** The command as the package builds it. The test scripts build it before they run the tests. */
export const COMMAND = join(import.meta.dirname, '..', 'dist', 'lima.js')

export interface Run {
	status: number | null
	stdout: string
	stderr: string
}

/** Run `lima` with these arguments in a working directory. */
export function lima(cwd: string, ...args: string[]): Run {
	const { error, status, stdout, stderr } = spawnSync(process.execPath, [COMMAND, ...args], { cwd, encoding: 'utf8', timeout: 120_000 })
	if (error) throw error
	return { status, stdout, stderr }
}

/**
 * Call the body with a new directory that holds these files, each by its path with `/`, and remove the directory once
 * the body has ended, or the promise that it returns. The directory is named as the file system names it: without a
 * symbolic link or a short name on the way, as a system's own temporary directory can have them.
 */
export function inTree<T>(files: Record<string, string | Uint8Array>, body: (root: string) => T): T {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lima-check-')))
	const remove = () => rmSync(root, { recursive: true, force: true })
	let result
	try {
		for (const [path, content] of Object.entries(files)) {
			const file = join(root, path)
			mkdirSync(dirname(file), { recursive: true })
			writeFileSync(file, content)
		}
		result = body(root)
	} catch (error) {
		remove()
		throw error
	}
	if (result instanceof Promise) return result.finally(remove) as T
	remove()
	return result
}

/** A path as this system spells it, from one with `/`. */
export const native = (path: string): string => path.split('/').join(sep)

/** The findings of a run with `--format json`. */
export function findingsOf(run: Run): Record<string, unknown>[] {
	const report = JSON.parse(run.stdout)
	return report.findings
}

/** What standard error says of a path of the command line that names nothing. */
export const namesNothing = (path: string): string => `lima: ${JSON.stringify(path)} names no file or directory. A path is a file or ` +
	'a directory, and a directory is walked recursively: no pattern is expanded\nSee lima --help\n'

/** What standard error says of an excluded path that names nothing. */
export const excludesNothing = (path: string): string => `lima: --exclude ${JSON.stringify(path)} names no file or directory, and nothing ` +
	'is left out for it. An excluded path is literal: no pattern is expanded\n'

/** What standard error says of a run that checked no file. */
export const NO_FILE = 'lima: no file was checked\n'

/** A file whose front matter is these lines, and a body. */
export const page = (...lines: string[]): string => ['---', ...lines, '---', 'Body', ''].join('\n')

// What a system says where it cannot make a link: Windows of a user without the privilege (EPERM), and a file system
// without links (EPERM on Linux, ENOTSUP or EOPNOTSUPP elsewhere, ENOSYS where the call is not there at all).
const NO_LINK = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

/**
 * Why this system does not let the test make such a link, or false where it does. A junction is what Windows lets any
 * user make, and elsewhere it is a symbolic link like another. Any other failure is a failure of the test.
 */
export function refusedLink(type: 'file' | 'junction'): string | false {
	return inTree({ 'target.md': '', 'target/page.md': '' }, root => {
		try {
			symlinkSync(join(root, type === 'file' ? 'target.md' : 'target'), join(root, 'link'), type)
			return false
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException
			if (code === undefined || !NO_LINK.has(code)) throw error
			return `this system does not let the test make a link to a ${type === 'file' ? 'file' : 'directory'} (${code})`
		}
	})
}
