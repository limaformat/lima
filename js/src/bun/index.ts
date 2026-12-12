import { parse } from '../index.ts'
import { emitModule } from './emit.ts'
import { readLima } from './read.ts'

type Builder = {
	onLoad(options: { filter: RegExp }, load: (args: { path: string }) => { contents: string; loader: 'js' }): void
}

const lima = {
	name: 'lima',
	setup(builder: Builder) {
		builder.onLoad({ filter: /\.lima$/ }, ({ path }) => ({
			contents: emitModule(readLima(path, parse)), loader: 'js',
		}))
	},
}

export default lima
