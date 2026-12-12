/// <reference path="./lima-modules.ts" preserve="true" />
import lima from './index.ts'

declare const Bun: { plugin(plugin: typeof lima): void }

Bun.plugin(lima)
