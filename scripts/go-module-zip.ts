#!/usr/bin/env bun
/**
 * The Go module as the module proxy serves it. A proxy has no archive that a release uploads: it asks Go to pack the
 * commit of a version, and Go's packer decides which files of go/ the module holds. A link, for one, is left out.
 *
 *   bun scripts/go-module-zip.ts <directory>
 *
 * Has Go pack the commit HEAD of this checkout, with <directory> as its module cache, and prints the path of the
 * module zip. Go fetches a module from the address its path names, so for this one command Git reads that address
 * as a repository in <directory> that holds HEAD. A change that is not committed is in no commit, and so in no module.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [directory, ...rest] = process.argv.slice(2)
if (!directory || rest.length) {
	console.error('Usage: bun scripts/go-module-zip.ts <directory>')
	process.exit(2)
}

const run = (command: string, args: string[], cwd: string, env: Record<string, string> = {}): string =>
	execFileSync(command, args, { cwd, encoding: 'utf8', timeout: 300_000, env: { ...process.env, ...env } }).trim()

// A checkout can lie in a Go workspace, which names several modules. A proxy packs this module by itself, so Go
// reads no workspace here.
const alone = { GOWORK: 'off' }
const module = run('go', ['list', '-m'], join(root, 'go'), alone)
// Go fetches a module of github.com from the repository that the first three elements of its path name.
const address = /^github\.com\/[^/]+\/[^/]+(?=\/|$)/.exec(module)?.[0]
if (!address) throw new Error(`expected a module path at github.com in go/go.mod, found ${module}`)
const commit = run('git', ['rev-parse', 'HEAD'], root)

const cache = resolve(directory)
mkdirSync(cache, { recursive: true })
// Go reads the repository as a proxy would: it fetches the commit and then its history by the branches and tags it
// finds. A checkout of a tag has no branch, and its tags need not be Go's. So Go reads a repository of its own that
// holds this commit and its history on one branch, and no tag.
const source = join(cache, 'source.git')
run('git', ['init', '--quiet', '--bare', source], root)
run('git', ['push', '--quiet', source, `${commit}:refs/heads/main`], root)
const downloaded = JSON.parse(run('go', ['mod', 'download', '-json', `${module}@${commit}`], cache, {
	...alone,
	GOMODCACHE: cache,
	// Go makes a module cache read-only, which the caller's cleanup of <directory> would trip over.
	GOFLAGS: '-modcacherw',
	GOPROXY: 'direct',
	GOSUMDB: 'off',
	GIT_CONFIG_COUNT: '1',
	GIT_CONFIG_KEY_0: `url.${pathToFileURL(source).href}.insteadOf`,
	GIT_CONFIG_VALUE_0: `https://${address}`,
})) as { Zip?: string; Origin?: { Hash?: string } }
if (!downloaded.Zip || downloaded.Origin?.Hash !== commit)
	throw new Error(`expected the module zip of commit ${commit}, found ${JSON.stringify(downloaded)}`)
process.stdout.write(`${downloaded.Zip}\n`)
