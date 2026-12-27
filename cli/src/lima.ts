// A run of the command `lima`. Standard output carries the report or diff, and standard error the problems.
import type { BigIntStats } from 'node:fs'
import { stat, type open } from 'node:fs/promises'
import systemPath, { type PlatformPath } from 'node:path'
import { splitFrontMatter } from '../../js/src/index.ts'
import { SKILL_FILE } from '../../js/tooling/front-matter-check.ts'
import { FixVerification } from '../../js/tooling/yaml-fixes.ts'
import { HELP, parseCommand, UsageError, type CheckCommand, type Format } from './arguments.ts'
import { checkText, fixFrontMatter, referencesNotice } from './check.ts'
import { unifiedDiff } from './diff.ts'
import { byCodeUnits, excludedPaths, inOutputOrder, reasonOf, selectFiles, type ReportProblem, type SelectedFile, type SystemName } from './files.ts'
import type { Finding } from './finding.ts'
import { MAXIMUM_FILE_BYTES, readText } from './read.ts'
import { replaceFile } from './write.ts'
import { onOneLine } from './report.ts'

/** What a run works with. The command gives it the process's own (main.ts). */
export interface Program {
	readonly version: string
	readonly reporters: Readonly<Record<Format, (findings: readonly Finding[]) => string>>
	readonly stdout: NodeJS.WritableStream
	readonly stderr: NodeJS.WritableStream
	readonly openForWrite?: typeof open
}

/** Output that could not be written. Its message says why. */
class OutputError extends Error {}

/**
 * Write a text and wait until the stream has taken it. A stream that fails says so to the callback of the write, in
 * an event, or in both: a full disk, a pipe that its reader has closed.
 */
function write(stream: NodeJS.WritableStream, text: string): Promise<void> {
	return new Promise((resolve, reject) => {
		stream.once('error', reject)
		stream.write(text, error => {
			if (error) return reject(error)
			stream.off('error', reject)
			resolve()
		})
	})
}

/**
 * The name of the directory that a file is a skill of, or undefined for a file that is not read as a skill. A file is
 * a skill by the path that reached it, and a skill of the directory on that path: an agent finds a skill where it is
 * linked, and `skills-ref` takes the name of the directory as it is given. The name of the file in the output does not
 * tell, since it is that path shortened from the working directory. A test gives the paths of another system.
 */
export function skillDirectory({ reached }: SelectedFile, profile: CheckCommand['profile'],
	{ basename, dirname }: Pick<PlatformPath, 'basename' | 'dirname'> = systemPath): string | undefined {
	const skill = profile === 'skills' || profile === undefined && SKILL_FILE.test(basename(reached))
	return skill ? basename(dirname(reached)) : undefined
}

/** A path that could not be checked, and why. */
export interface Problem {
	readonly path: string
	readonly reason: string
	/** The name as the system has it, where it is not text: other such names can show as the same path. */
	readonly name?: SystemName
}

/**
 * What standard error says of the paths that could not be checked, in the order of the output and not in the order in
 * which a directory lists its entries: by path, then by reason, both by code units.
 *
 * A path has one line, the first in that order. Several steps can fail for one path, and which do is up to the system:
 * for a file that may not be read, macOS refuses its real path as a path of the command line, and the walk of another
 * path finds it and cannot open it. A directory that two paths reach is read twice.
 *
 * A name that is not text is an entry of its own, whatever path it shows as, and keeps its line. The reasons of such
 * names hold their bytes or code units with as many digits for each, so their order is that of the names.
 */
export function problemLines(problems: readonly Problem[]): string[] {
	const ordered = [...problems].sort((a, b) => inOutputOrder(a.path, b.path) || byCodeUnits(a.reason, b.reason))
	const said = new Set<string>()
	const lines = new Set<string>()
	for (const { path, reason, name } of ordered) {
		if (name === undefined) {
			if (said.has(path)) continue
			said.add(path)
		}
		lines.add(onOneLine(`${path}: ${reason}`))
	}
	return [...lines]
}

const fileIdentity = ({ dev, ino }: BigIntStats): string => `${dev}:${ino}`

/** Check the files and write what was found. The result is the exit status. */
async function check(command: CheckCommand, program: Program, complain: (message: string) => Promise<void>): Promise<number> {
	const problems: Problem[] = []
	const problem: ReportProblem = (path, reason, name) => { problems.push({ path, reason, name }) }
	const findings: Finding[] = []
	const notices: string[] = []
	const excluded = await excludedPaths(command.exclude)
	let changed = false
	let checked = 0
	const files = (await selectFiles(command.paths, excluded.paths, problem))
		.map(file => {
			const skill = skillDirectory(file, command.profile)
			const isSkill = file.hasSkillName || skill !== undefined
			const reader = isSkill ? 'yaml' : command.reader
			return { ...file, skill, isSkill, reader, protectedSkill: isSkill && command.profile !== 'none' }
		})
	// An ordinary name can reach a skill later in output order. Discover the skill identities first, then look
	// up ordinary paths only if a skill has another link and the result could affect reading or editing.
	const protectSkillLinks = command.mode !== 'check' && command.profile !== 'none'
	const linkedSkills = new Set<string>()
	if (files.some(file => file.reader === 'lima' || protectSkillLinks && !file.protectedSkill)) {
		for (const file of files) {
			if (!file.isSkill) continue
			try {
				const info = await stat(file.path, { bigint: true })
				if (info.nlink > 1n) linkedSkills.add(fileIdentity(info))
			} catch (error) {
				problem(file.name, reasonOf(error))
			}
		}
	}
	for (const file of files) {
		let { reader } = file
		let editable = command.mode !== 'check' && !file.protectedSkill
		let source
		try {
			if (linkedSkills.size && (reader === 'lima' || protectSkillLinks && editable) &&
				linkedSkills.has(fileIdentity(await stat(file.path, { bigint: true })))) {
				reader = 'yaml'
				if (protectSkillLinks) editable = false
			}
			source = await readText(file.path)
		} catch (error) {
			problem(file.name, reasonOf(error))
			continue
		}
		checked++
		const split = editable ? splitFrontMatter(source) : undefined
		if (split?.kind === 'present') {
			const verification = new FixVerification()
			const edit = fixFrontMatter(split, verification, reader)
			let written = false
			let failure: string | undefined
			if (edit) {
				const updated = source.slice(0, edit.start) + edit.document + source.slice(edit.end)
				if (Buffer.byteLength(updated) > MAXIMUM_FILE_BYTES) {
					failure = 'the fixed file would exceed 128 MiB'
				} else if (command.mode === 'diff') {
					await output(program, unifiedDiff(file.name, source, edit))
					changed = true
				} else {
					try {
						await replaceFile(file.path, updated, source, program.openForWrite)
						source = updated
						written = true
					} catch (error) {
						failure = reasonOf(error)
					}
				}
			}
			if (verification.blockedByReferences) notices.push(onOneLine(referencesNotice(file.name,
				verification.blockedByReferences, split, edit, written)))
			const n = verification.unchecked
			if (n) notices.push(onOneLine(`${file.name}: verification budget spent, ${n} ${n === 1 ? 'form' : 'forms'} not checked`))
			if (failure !== undefined) {
				problem(file.name, failure)
				continue
			}
		}
		if (command.mode === 'diff') continue
		for (const finding of checkText(source, file.skill, reader)) findings.push({ file: file.name, ...finding })
	}
	// What a run says beside its findings is said once the files are known, so that a usage error is all that its run
	// says. Two of it leave the exit status as it is, an excluded path that names nothing and a run without a file: a
	// typing error and paths that leave out everything show, and a directory that is gone breaks no run.
	for (const path of excluded.missing) {
		await complain(onOneLine(`--exclude ${JSON.stringify(path)} names no file or directory, and nothing is left out for it. ` +
			'An excluded path is literal: no pattern is expanded'))
	}
	for (const notice of notices) await complain(notice)
	for (const line of problemLines(problems)) await complain(line)
	if (checked === 0) await complain('no file was checked')
	if (command.mode === 'diff') return problems.length ? 2 : Number(changed)
	const report = program.reporters[command.format](findings)
	// A report without findings can be empty. Then nothing is written, and nothing can fail.
	if (report !== '') await output(program, report)
	// Warnings are advisory: they are shown, and they fail a run only on request.
	const failed = findings.some(finding => finding.severity === 'error' || command.failOnWarnings)
	return problems.length ? 2 : failed ? 1 : 0
}

async function output(program: Program, text: string): Promise<void> {
	try {
		await write(program.stdout, text)
	} catch (error) {
		throw new OutputError(`cannot write to standard output: ${reasonOf(error)}`)
	}
}

/**
 * Run the command with these arguments and return the exit status once everything is written. Nothing is thrown: what
 * goes wrong is said on standard error, and the status is 2.
 */
export async function run(args: string[], program: Program): Promise<number> {
	// Where standard error fails too, nothing is left to say it with. The status still tells.
	const complain = (message: string) => write(program.stderr, `lima: ${message}\n`).catch(() => {})
	try {
		const command = parseCommand(args)
		if (command.kind === 'check') return await check(command, program, complain)
		await output(program, command.kind === 'help' ? HELP : `${program.version}\n`)
		return 0
	} catch (error) {
		if (error instanceof UsageError) await complain(`${onOneLine(error.message)}\nSee lima --help`)
		else if (error instanceof OutputError) await complain(onOneLine(error.message))
		else await complain(`internal error: ${error instanceof Error ? error.stack : error}`)
		return 2
	}
}
