// Generate single edits at executable TypeScript syntax nodes.
import ts from 'typescript-classic'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, statSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const operators = new Map(Object.entries({
	'<': '<=', '<=': '<', '>': '>=', '>=': '>',
	'===': '!==', '!==': '===', '==': '!=', '!=': '==',
	'&&': '||', '||': '&&',
}))

export interface Mutant {
	file: string
	id: string
	start: number
	end: number
	after: string
}

export function inventory(directory: string) {
	const sources = new Map<string, string>()
	const mutants: Mutant[] = []
	const ids = new Set<string>()
	const paths = readdirSync(directory, { recursive: true, encoding: 'utf8' })
	for (const file of paths.filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts')).sort()) {
		const source = readFileSync(join(directory, file), 'utf8')
		sources.set(file, source)
		const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
		function add(node: ts.Node, after: string, kind: string) {
			const start = node.getStart(tree)
			const { line, character } = tree.getLineAndCharacterOfPosition(start)
			// Bind exceptions to their exact expression as well as their location.
			const context = node.parent.getText(tree).replaceAll('\r\n', '\n')
			const digest = createHash('sha256').update(context).digest('hex').slice(0, 10)
			const id = `${file.replaceAll('\\', '/')}:${line + 1}:${character + 1} ${kind} ${digest}`
			if (ids.has(id)) throw new Error(`Duplicate mutant: ${id}`)
			ids.add(id)
			mutants.push({ file, id, start, end: node.end, after })
		}
		function visit(node: ts.Node) {
			if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return
			if (ts.isBinaryExpression(node)) {
				const op = node.operatorToken.getText(tree)
				const replacement = operators.get(op)
				if (replacement) add(node.operatorToken, replacement, op + ' -> ' + replacement)
				else if ((op === '+' || op === '-') && node.right.getText(tree) === '1')
					add(node.operatorToken, op === '+' ? '-' : '+', 'reverse unit offset')
			} else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
				add(node, '(' + node.operand.getText(tree) + ')', 'remove negation')
			} else if (ts.isPostfixUnaryExpression(node) && !ts.isExpressionStatement(node.parent) && !ts.isForStatement(node.parent)) {
				add(node, node.operand.getText(tree), node.operator === ts.SyntaxKind.PlusPlusToken ? 'omit increment' : 'omit decrement')
			} else if (ts.isReturnStatement(node) && !node.expression) {
				add(node, '{}', 'remove early return')
			} else if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
				add(node, '{}', 'omit call')
			} else if (ts.isVariableDeclaration(node) && node.initializer && ts.isNumericLiteral(node.initializer)
				&& /^[A-Z][A-Z_]+$/.test(node.name.getText(tree))) {
				add(node.initializer, String(Number(node.initializer.text) + 1), 'raise constant')
			} else if (ts.isArrayLiteralExpression(node) && node.elements.length && node.elements.every(ts.isNumericLiteral)) {
				add(node, '[]', 'empty numeric table')
			}
			ts.forEachChild(node, visit)
		}
		visit(tree)
	}
	if (!mutants.length) throw new Error('No mutants generated')
	return { sources, mutants }
}

// The campaign's copy of a checkout is its working tree as Git lists it: every tracked file and every new file that
// no ignore rule covers. A test may read any of them, and a list kept here would lack the next one. Git does not enter
// a repository of its own inside the working tree: it lists its directory alone, with a slash at the end, and the copy
// leaves it out as Git does.
// Two paths stay out. js/bunfig.toml demands full coverage of every Bun run in js/, and the campaign runs single test
// files, whose mutants and loop guards leave lines unreached. js/node_modules is linked in at the end, whatever it is
// in the checkout: a directory there is ignored, but a link to the dependencies is listed, since the ignore rule
// names a directory.
const NOT_COPIED = new Set(['js/bunfig.toml', 'js/node_modules'])

export function copyWorkingTree(root: string, directory: string) {
	const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
		{ cwd: root, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })
	for (const path of new Set(listed.split('\0'))) {
		if (!path || path.endsWith('/') || NOT_COPIED.has(path)) continue
		const source = join(root, path)
		const destination = join(directory, path)
		// The index still lists a file that the working tree has deleted.
		if (!existsSync(source)) continue
		if (lstatSync(source).isSymbolicLink() && statSync(source).isDirectory()) {
			// A directory junction can be created on Windows without the privileges of a directory symlink.
			mkdirSync(dirname(destination), { recursive: true })
			symlinkSync(resolve(dirname(source), readlinkSync(source)), destination, 'junction')
		} else {
			cpSync(source, destination)
		}
	}
	symlinkSync(join(root, 'js/node_modules'), join(directory, 'js/node_modules'), 'junction')
}

// A slipped cursor can otherwise revisit the same input forever. Bound each
// individual scanner/stack loop in the isolated copy, including the baseline.
export function guardLoops(file: string, source: string) {
	const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
	const inserts: { at: number; text: string }[] = []
	const guard = '{ if (++mutationTrips > 131072) { console.error("Lima mutation loop limit"); throw new Error("Mutation loop limit"); } '
	function visit(node: ts.Node) {
		if (ts.isWhileStatement(node) || ts.isForStatement(node)) {
			inserts.push({ at: node.getStart(tree), text: '{ let mutationTrips = 0; ' })
			inserts.push({ at: node.statement.getStart(tree), text: guard })
			ts.forEachChild(node, visit)
			inserts.push({ at: node.end, text: '}}' })
		} else ts.forEachChild(node, visit)
	}
	visit(tree)
	let result = '', offset = 0
	for (const { at, text } of inserts) {
		result += source.slice(offset, at) + text
		offset = at
	}
	result += source.slice(offset)
	// Invalid edits and instrumentation errors must never score as test failures.
	const { diagnostics } = ts.transpileModule(result, { fileName: file, reportDiagnostics: true,
		compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } })
	if (diagnostics?.length) throw new Error(`Invalid mutant in ${file}: ${diagnostics[0].messageText}`)
	return result
}
