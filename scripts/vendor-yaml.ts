// Keep yaml's browser build and declarations beside the checker so the GitHub Action can run from source without npm.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const installed = join(root, 'cli/node_modules/yaml')
const vendored = join(root, 'cli/vendor/yaml')
const command = 'bun scripts/vendor-yaml.ts'
const check = process.argv[2] === '--check'
if (process.argv.length !== (check ? 3 : 2)) throw new Error(`Usage: ${command} [--check]`)

function files(directory: string): string[] {
	return readdirSync(directory, { recursive: true, withFileTypes: true }).flatMap(entry => {
		const path = relative(directory, join(entry.parentPath, entry.name))
		if (entry.isFile()) return [path]
		if (entry.isDirectory()) return []
		throw new Error(`Expected a regular file or directory: ${join(relative(root, directory), path)}`)
	})
}

const manifest = 'package.json'
if (!existsSync(join(installed, manifest))) throw new Error('Install the CLI development dependencies before checking or copying yaml')
const { name, version } = JSON.parse(readFileSync(join(installed, manifest), 'utf8'))
if (name !== 'yaml') throw new Error(`Expected the installed package to be named yaml, found ${JSON.stringify(name)}`)
for (const directory of ['cli', 'editors/lsp', 'editors/vscode']) {
	const { devDependencies } = JSON.parse(readFileSync(join(root, directory, manifest), 'utf8'))
	if (version !== devDependencies.yaml)
		throw new Error(`The installed yaml version must match the exact pin in ${directory}/${manifest}`)
}

const browser = join('browser', 'dist') + sep
const declarations = 'dist' + sep
const distribution = files(installed).filter(file => file.startsWith(browser) || (file.startsWith(declarations) && file.endsWith('.d.ts')))
const paths = [manifest, 'LICENSE', join('browser', manifest), ...distribution]
const inputs = paths.map(file => [file, readFileSync(join(installed, file))] as const)
if (check) {
	const current = new Set(existsSync(vendored) ? files(vendored) : [])
	if (inputs.some(([file, bytes]) => !current.delete(file) || !bytes.equals(readFileSync(join(vendored, file)))) || current.size) {
		console.error(`cli/vendor/yaml differs from the installed package. Regenerate it with ${command}`)
		process.exitCode = 1
	}
} else {
	rmSync(vendored, { recursive: true, force: true })
	for (const [file, bytes] of inputs) {
		const target = join(vendored, file)
		mkdirSync(dirname(target), { recursive: true })
		writeFileSync(target, bytes)
	}
}
