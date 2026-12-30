// The command as the pre-commit hook runs it (cli/pre-commit/.pre-commit-hooks.yaml): at the root of a repository, the
// entry `lima check`, the args of the hook or of a configuration, and then the staged files that the hook's `files`
// takes, each as one argument. These tests stand for pre-commit and run the built command so. What the template says,
// its entry and its args among it, is tested where a YAML parser is (js/test/pre-commit-hook.test.ts).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MARKDOWN } from '../src/files.ts'
import { inTree, lima, native, NO_FILE, page } from './run.ts'

const refused = page('a: [[1]]')
const warned = page('version: 1.10')
const error = (file: string) => `${file}:2:5: error INVALID_FLOW_SYNTAX forbidden nested collection: "[1]"\n`
const warning = (file: string) => `${file}:2:10: warning lint/float-spelling 1.10 reads as the number 1.1. Quote the value if its spelling matters: "1.10"\n`

/** The args of the hook, and those of a configuration as the READMEs show them. Both end with `--`. */
const ARGS = ['--']
const CONFIGURED = ['--fail-on-warnings', '--exclude=content/drafts', '--']

/**
 * Runs the hook on staged files: pre-commit hands it those that the pattern of `files` takes, by their paths with `/`.
 * These are the files whose names a walk takes, which the first test has Python show of the pattern.
 */
const hook = (root: string, args: string[], staged: string[]) => lima(root, 'check', ...args, ...staged.filter(file => MARKDOWN.test(file)))

// pre-commit is a program of Python: it compiles the pattern of `files` and searches each path with it. The interpreter
// is the one of the gate (check.sh): PYTHON, or the first of python3 and python that runs, as a placeholder named
// python3 can exist on Windows. A checkout without Python skips the test, as the gate says of its Python checks. CI
// requires Python.
const python = [process.env.PYTHON, 'python3', 'python']
	.find(command => command !== undefined && command !== '' && spawnSync(command, ['-c', 'import re'], { timeout: 60_000 }).status === 0)
const SEARCH = 'import json, re, sys\npattern = re.compile(sys.argv[1])\nprint(json.dumps([path for path in json.load(sys.stdin) if pattern.search(path)]))\n'

/** The paths that pre-commit hands a hook whose `files` is this pattern. */
function searched(pattern: string, paths: string[]): string[] {
	// Isolated from the directory and the environment, with UTF-8 on its streams whatever the system has. The paths
	// come from a file as its standard input: a piped input of spawnSync was seen never to end on macOS
	// (corpus/runner/src/lima-2/protocol.ts).
	const directory = mkdtempSync(join(tmpdir(), 'lima-paths-'))
	let run
	try {
		const file = join(directory, 'paths.json')
		writeFileSync(file, JSON.stringify(paths))
		const input = openSync(file, 'r')
		try {
			run = spawnSync(python!, ['-I', '-X', 'utf8', '-c', SEARCH, pattern], { stdio: [input, 'pipe', 'pipe'], encoding: 'utf8', timeout: 60_000 })
		} finally {
			closeSync(input)
		}
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
	const { error, status, stdout, stderr } = run
	if (error) throw error
	assert.strictEqual(status, 0, stderr)
	return JSON.parse(stdout)
}

describe('the pre-commit hook', () => {
	// A walk takes a name by MARKDOWN, as JavaScript reads it. Python reads a pattern of the same letters otherwise: its
	// `i` takes the Kelvin sign for a k, and its `$` stands before a line feed at the end too.
	test('takes the staged files whose names a walk takes, and no other, as Python reads its pattern', { skip: python === undefined && 'Python is not installed' }, () => {
		const template = readFileSync(join(import.meta.dirname, '..', 'pre-commit', '.pre-commit-hooks.yaml'), 'utf8')
		// A scalar of YAML in single quotes without a quote in it is its text.
		const stated = [...template.matchAll(/^  files: '([^'\n]*)'$/gm)].map(line => line[1]!)
		assert.strictEqual(stated.length, 1)
		const taken = ['a.md', 'A.MD', 'b.markdown', 'c.MarkDown', 'd.mdx', 'e.MdX', '.md', 'x.y.md', 'docs/deep/page.md', 'Übersicht.md', '-draft.markdown',
			'with space.md', 'line\nfeed.md']
		const passedBy = ['bad.md\n', 'x.mar\u212Adown', 'x.MAR\u212ADOWN', 'notes.txt', 'markdown', 'amd', 'a.md.txt', 'a.mdown', 'a.md ', 'a.md\r', 'a.mdx\n',
			'a.markdown\n', 'md']
		// The rule of the walk, of each name.
		assert.deepStrictEqual(taken.filter(name => !MARKDOWN.test(name)), [])
		assert.deepStrictEqual(passedBy.filter(name => MARKDOWN.test(name)), [])
		assert.deepStrictEqual(searched(stated[0]!, [...taken, ...passedBy]), taken)
		// The test tells the patterns apart: the letters of the walk's pattern, as Python reads them, take the two.
		assert.deepStrictEqual(searched(`(?${MARKDOWN.flags})${MARKDOWN.source}`, passedBy), ['bad.md\n', 'x.mar\u212Adown', 'x.MAR\u212ADOWN', 'a.mdx\n', 'a.markdown\n'])
	})

	const repository = {
		'clean.md': page('title: Fine'),
		'docs/bad.MDX': refused,
		'-draft.markdown': warned,
		'--help.md': refused,
		'notes.txt': refused,
		'unrelated.md': refused,
		'content/drafts/wip.md': refused,
		'content/drafts-old/kept.md': warned,
	}

	test('passes a commit of files without an error, and checks no file that is not staged, whatever it holds', () => {
		inTree(repository, root => {
			// unrelated.md has an error and is not staged. notes.txt is staged, and the hook does not take it.
			assert.deepStrictEqual(hook(root, ARGS, ['clean.md', 'notes.txt']), { status: 0, stdout: '', stderr: '' })
			// A warning is written, which pre-commit shows of a hook that fails or with verbose, and does not fail the commit.
			assert.deepStrictEqual(hook(root, ARGS, ['clean.md', '-draft.markdown']), { status: 0, stdout: warning('-draft.markdown'), stderr: '' })
		})
	})

	test('fails a commit for a staged file with an error, in any case of its extension', () => {
		inTree(repository, root => {
			assert.deepStrictEqual(hook(root, ARGS, ['clean.md', 'docs/bad.MDX']), { status: 1, stdout: error(native('docs/bad.MDX')), stderr: '' })
		})
	})

	// Without the `--` of the args, the command would refuse each of the two names as an option that it does not take,
	// and check no file.
	test('reads a staged file whose name starts with a hyphen as a path, after the -- of its args', () => {
		inTree(repository, root => {
			assert.deepStrictEqual(hook(root, ARGS, ['-draft.markdown', '--help.md', 'clean.md']),
				{ status: 1, stdout: error('--help.md') + warning('-draft.markdown'), stderr: '' })
		})
	})

	// The decision: pre-commit names each staged file, and an excluded directory holds for the ones in it.
	test('leaves out a staged file under an excluded directory without a line, with the args of a configuration', () => {
		inTree(repository, root => {
			// Not excluded, the file would fail the commit.
			assert.deepStrictEqual(hook(root, ARGS, ['content/drafts/wip.md', 'clean.md']), { status: 1, stdout: error(native('content/drafts/wip.md')), stderr: '' })
			assert.deepStrictEqual(hook(root, CONFIGURED, ['content/drafts/wip.md', 'clean.md']), { status: 0, stdout: '', stderr: '' })
			// The other options of the args hold, and so does a directory beside the excluded one.
			assert.deepStrictEqual(hook(root, CONFIGURED, ['content/drafts/wip.md', 'content/drafts-old/kept.md', '-draft.markdown']),
				{ status: 1, stdout: warning('-draft.markdown') + warning(native('content/drafts-old/kept.md')), stderr: '' })
			// A commit of excluded files alone passes, and the run says that it checked none.
			assert.deepStrictEqual(hook(root, CONFIGURED, ['content/drafts/wip.md']), { status: 0, stdout: '', stderr: NO_FILE })
		})
	})
})
