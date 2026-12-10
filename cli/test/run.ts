// What the tests share: they run the built command as a process, on files in a directory of their own. The runtime of
// the command is the one that runs the test, so `bun run test` drives it under Bun and `bun run test:node` under Node.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
 * Call the body with a new directory that holds these files, each by its path with `/`, and remove the directory
 * after. The directory is named without a symbolic link on the way, as a system's own temporary directory can be.
 */
export function inTree<T>(files: Record<string, string | Uint8Array>, body: (root: string) => T): T {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'lima-check-')))
	try {
		for (const [path, content] of Object.entries(files)) {
			const file = join(root, path)
			mkdirSync(dirname(file), { recursive: true })
			writeFileSync(file, content)
		}
		return body(root)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
}

/** A path as this system spells it, from one with `/`. */
export const native = (path: string): string => path.split('/').join(sep)

/** The findings of a run with `--format json`. */
export function findingsOf(run: Run): Record<string, unknown>[] {
	const report = JSON.parse(run.stdout)
	return report.findings
}

/** A file whose front matter is these lines, and a body. */
export const page = (...lines: string[]): string => ['---', ...lines, '---', 'Body', ''].join('\n')
