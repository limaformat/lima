export type FormKind = 'numbered list' | 'table' | 'ebnf fence'

/** The two columns of readings in a table of changed readings: the earlier ones, and the edition its cases give. */
export interface ChangedColumns { earlier: string; edition: string }

type Form =
	| { kind: FormKind; use: 'rules' }
	| { kind: FormKind; use: 'excluded'; reason: string; examples?: false }
	// A table of examples, rendered from the cases. A table of changed readings names its columns of readings.
	| { kind: 'table'; use: 'excluded'; reason: string; examples: true; changed?: ChangedColumns }

export type SpecForms = Readonly<Record<string, readonly Form[]>>

const steps = { kind: 'numbered list', use: 'rules' } as const
const grammar = { kind: 'ebnf fence', use: 'rules' } as const
const ruleTable = { kind: 'table', use: 'rules' } as const
const examples = { kind: 'table', use: 'excluded', examples: true, reason: 'Shows example calls and outcomes.' } as const
const changed = (earlier: string, edition: string) =>
	({ kind: 'table', use: 'excluded', examples: true, changed: { earlier, edition }, reason: `Compares earlier readings with ${edition} examples.` }) as const

// Each section lists its forms in source order. A numbered list includes its sub-steps in the same form.
// Example tables show cases, so they are excluded from rule extraction.
export const specForms: SpecForms = {
	'2': [steps, examples],
	'3': [grammar, steps, examples],
	'3.1': [grammar, steps],
	'4.1': [steps, examples],
	'4.2': [steps, examples],
	'4.3': [grammar],
	'5.1': [steps, examples],
	'5.2': [steps, examples],
	'5.3': [steps, examples],
	'5.4': [grammar],
	'5.5': [steps, examples],
	'6': [grammar, steps, examples],
	'7': [ruleTable],
	'8': [grammar, examples],
	'8.1': [steps, examples],
	'9.1': [steps, examples],
	'9.2': [steps, examples],
	'9.3': [steps, ruleTable, examples],
	'9.4': [steps, examples],
	'10': [ruleTable, ruleTable],
	'10.1': [ruleTable],
	'11': [
		{ kind: 'numbered list', use: 'excluded', reason: 'Describes release decisions.' },
		{ kind: 'table', use: 'excluded', reason: 'Summarises differences from the YAML baseline.' },
	],
	'12': [changed('Earlier reading', 'Lima 2.1')],
	'12.1': [changed('Earlier reading', 'Lima 2.1')],
	'12.2': [changed('Lima 2.0', 'Lima 2.1')],
	'12.4': [changed('Lima 2.2', 'Lima 2.3')],
	'12.5': [changed('Lima 2.3', 'Lima 2.4')],
	'13': [{ kind: 'table', use: 'excluded', reason: 'Lists the public representations by binding.' }, steps],
}
