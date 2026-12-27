import { parseArgs } from 'node:util'
import { DEFAULT_FRONT_MATTER_READER, FRONT_MATTER_READERS, type FrontMatterReader } from '../../js/tooling/yaml-fixes.ts'

export const HELP = `Usage: lima check [options] [--] [path...]
       lima --help | --version

Check the front matter of Markdown files: what Lima rejects, and what it reads
differently from what the author likely meant.

A path is a file or a directory, or a link to one. A file is checked whatever
its extension. A directory is walked recursively for .md, .markdown and .mdx
files, hidden directories included, without .git and node_modules, and without
following a link. No pattern is expanded and no ignore file is read. Without a
path, the working directory is checked.

Options:
  --exclude <path>           Leave out a file, or a directory and all that is
                             under it. The path is literal, and the option
                             can be repeated
  --format text|github|json  How the findings are written (default: text)
  --reader yaml|lima         Who reads the front matter (default: yaml)
  --profile skills|none      Check every file as an Agent Skills SKILL.md, or
                             none (default: each file named SKILL.md)
  --fix                      Write the fixes, then report what remains
  --diff                     Show the fixes as a unified diff, write nothing
  --fail-on-warnings         Exit with status 1 on a warning too
  -h, --help                 Show this help
  --version                  Show the version

Check, --diff and --fix use the same reader for each file. To migrate a
page to Lima, use --reader lima --fix. A SKILL.md always uses YAML, even
with --profile none. --profile skills also uses YAML for every file and
cannot be combined with --reader lima. By default, skills are protected
from edits. --diff ignores --format and --fail-on-warnings.

Exit status:
  0  Check or --fix: no remaining error (or warning with --fail-on-warnings)
     --diff: no file would change
  1  Check or --fix: a remaining error, or a warning with --fail-on-warnings
     --diff: a file would change
  2  Incomplete run, including wrong usage or a read or write failure
`

const FORMATS = ['text', 'github', 'json'] as const
const PROFILES = ['skills', 'none'] as const

export type Format = typeof FORMATS[number]

export interface CheckCommand {
	readonly kind: 'check'
	readonly format: Format
	/** The reader for ordinary files. Skills use YAML. */
	readonly reader: FrontMatterReader
	/** The profile for every file, or for none. Without one, the name of a file selects its profile. */
	readonly profile: typeof PROFILES[number] | undefined
	readonly mode: 'check' | 'fix' | 'diff'
	readonly failOnWarnings: boolean
	readonly paths: readonly string[]
	/** The paths that the run leaves out, as they were typed: each is literal, as a path to check is. */
	readonly exclude: readonly string[]
}

export type Command = { readonly kind: 'help' | 'version' } | CheckCommand

/** A command line that `lima` does not take. Its message says why. */
export class UsageError extends Error {}

function choice<T extends string>(option: string, choices: readonly T[], value: string): T {
	const chosen = choices.find(choice => choice === value)
	if (chosen === undefined) throw new UsageError(`--${option} takes ${choices.join('|')}, not ${JSON.stringify(value)}`)
	return chosen
}

function parse(args: string[]) {
	try {
		return parseArgs({
			args,
			allowPositionals: true,
			options: {
				exclude: { type: 'string', multiple: true, default: [] },
				format: { type: 'string', default: 'text' },
				reader: { type: 'string', default: DEFAULT_FRONT_MATTER_READER },
				profile: { type: 'string' },
				fix: { type: 'boolean' },
				diff: { type: 'boolean' },
				'fail-on-warnings': { type: 'boolean', default: false },
				help: { type: 'boolean', short: 'h', default: false },
				version: { type: 'boolean', default: false },
			},
		})
	} catch (error) {
		// parseArgs names what it refuses in a TypeError with a code of its own.
		if (error instanceof TypeError && String((error as NodeJS.ErrnoException).code).startsWith('ERR_PARSE_ARGS_'))
			throw new UsageError(error.message)
		throw error
	}
}

export function parseCommand(args: string[]): Command {
	const { values, positionals: [command, ...paths] } = parse(args)
	if (values.help) return { kind: 'help' }
	if (values.version) return { kind: 'version' }
	if (command !== 'check') throw new UsageError(command === undefined ? 'expected the command check' : `unknown command ${JSON.stringify(command)}`)
	if (values.fix && values.diff) throw new UsageError('--diff and --fix cannot be used together')
	const reader = choice('reader', FRONT_MATTER_READERS, values.reader)
	const profile = values.profile === undefined ? undefined : choice('profile', PROFILES, values.profile)
	if (reader === 'lima' && profile === 'skills') throw new UsageError('--profile skills cannot be used with --reader lima because skills are read as YAML')
	if (paths.includes('')) throw new UsageError('a path must not be empty')
	// An empty path would be the working directory, and the run would leave out everything.
	if (values.exclude.includes('')) throw new UsageError('an excluded path must not be empty')
	return {
		kind: 'check',
		format: choice('format', FORMATS, values.format),
		reader,
		profile,
		mode: values.fix ? 'fix' : values.diff ? 'diff' : 'check',
		failOnWarnings: values['fail-on-warnings'],
		paths: paths.length ? paths : ['.'],
		exclude: values.exclude,
	}
}
