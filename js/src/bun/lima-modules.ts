declare module '*.lima' {
	const value: ReturnType<typeof import('../index.js').parse>
	export default value
}
