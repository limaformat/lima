// This runs before the gate loads any TypeScript, including on older Node releases.
const { engines } = require('../package.json')
const requirement = engines && engines.node
const versionRange = /^>=(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
if (typeof requirement !== 'string' || !versionRange.test(requirement)) {
	console.error('check.sh: expected js/package.json engines.node in the form >=<major>.<minor>.<patch>, got ' + JSON.stringify(requirement))
	process.exitCode = 1
} else {
	const minimum = requirement.slice(2).split('.').map(Number)
	const installed = process.versions.node.split('.').map(Number)
	const difference = minimum.findIndex((part, index) => part !== installed[index])
	if (difference !== -1 && installed[difference] < minimum[difference]) {
		console.error(`check.sh: js/package.json requires Node.js ${requirement}, found ${process.version} on PATH`)
		process.exitCode = 1
	}
}
