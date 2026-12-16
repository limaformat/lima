/**
 * Node.js counterpart to vs-yaml.ts. Run `bun run build` in `js/` first,
 * then `bun run bench:vs-yaml:node`. Add `--json` for JSON output.
 */

import { parseCore, stringifyCore } from '../dist/index.js'
import { compareWithYaml } from './vs-yaml.ts'

compareWithYaml({ parseCore, stringifyCore }, 'node')
