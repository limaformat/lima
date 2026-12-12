import { parseArgs } from 'node:util'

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
  --profile skills|none      Check every file as an Agent Skills SKILL.md, or
                             none (default: each file named SKILL.md)
  --fail-on-warnings         Exit with status 1 on a warning too
  -h, --help                 Show this help
  --version                  Show the version

Exit status:
  0  Every file was checked, and none has an error
  1  A file has an error, or a warning with --fail-on-warnings
  2  The check is incomplete: wrong usage, a file that could not be read, or
     output that could not be written
`

const FORMATS = ['text', 'github', 'json'] as const
const PROFILES = ['skills', 'none'] as const

export type Format = typeof FORMATS[number]

export interface CheckCommand {
	readonly kind: 'check'
	readonly format: Format
	/** The profile for every file, or for none. Without one, the name of a file selects its profile. */
	readonly profile: typeof PROFILES[number] | undefined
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
				profile: { type: 'string' },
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
	if (paths.includes('')) throw new UsageError('a path must not be empty')
	// An empty path would be the working directory, and the run would leave out everything.
	if (values.exclude.includes('')) throw new UsageError('an excluded path must not be empty')
	return {
		kind: 'check',
		format: choice('format', FORMATS, values.format),
		profile: values.profile === undefined ? undefined : choice('profile', PROFILES, values.profile),
		failOnWarnings: values['fail-on-warnings'],
		paths: paths.length ? paths : ['.'],
		exclude: values.exclude,
	}
}
