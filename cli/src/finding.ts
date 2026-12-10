/** What `lima check` reports about one place in one file. */
export interface Finding {
	/** The path of the file from the working directory. */
	readonly file: string
	/** One-based line of the file. */
	readonly line: number
	/** One-based column in Unicode code points. A condition of the whole document has none. */
	readonly column?: number
	readonly severity: 'error' | 'warning'
	/** A Core code such as `DUPLICATE_KEY`, or the id of a rule of the checker such as `lint/float-spelling`. */
	readonly ruleId: string
	/** What was found. It may hold any text of the file, so each output format escapes it for itself. */
	readonly message: string
	/** What the author can do about it. */
	readonly hint?: string
}

/** A finding of the file that is being checked. */
export type FileFinding = Omit<Finding, 'file'>
