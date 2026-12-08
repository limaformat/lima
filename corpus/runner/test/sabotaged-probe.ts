// The TypeScript probe with its public parseCore replaced by one that returns an empty mapping, whatever the input.
// Reading the call again then fails on its own, and that failure must not pass as the public call's outcome.
import { entries, serve } from '../src/lima-2/typescript-probe.ts'

serve({ ...entries, parseCore: () => Object.create(null) })
