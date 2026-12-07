// Overlap independent fixture reads without opening a whole suite at once.
// Consume each batch in filename order, including when several files fail.
export async function mapCaseFiles<T>(files: readonly string[], load: (file: string) => Promise<T>): Promise<T[]> {
	const batchSize = 16
	const results: T[] = []
	for (let start = 0; start < files.length; start += batchSize) {
		const batch = files.slice(start, start + batchSize)
		for (const result of await Promise.allSettled(batch.map(load))) {
			if (result.status === 'rejected') throw result.reason
			results.push(result.value)
		}
	}
	return results
}
