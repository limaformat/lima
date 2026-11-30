// This runs before the gate loads any TypeScript, including on older Node releases.
const { engines } = require('../package.json')
const requirement = engines && engines.node
const minimum = typeof requirement === 'string' && /^>=(0|[1-9]\d*)$/.exec(requirement)
if (!minimum) {
	console.error('check.sh: expected js/package.json engines.node in the form >=<major>, got ' + JSON.stringify(requirement))
	process.exitCode = 1
} else if (Number(process.versions.node.split('.')[0]) < Number(minimum[1])) {
	console.error(`check.sh: js/package.json requires Node.js ${requirement}, found ${process.version} on PATH`)
	process.exitCode = 1
}
