# Word-count methodology

Reproduces the "Numbers instead of adjectives" comparison in `README.md` and
on the limaformat.dev homepage: specification word counts, and
implementation code/comment word counts for Lima vs. js-yaml.

No script for this existed before this one — the original 2026 numbers were
reconstructed from a documented methodology (README's "How much smaller,
actually" section) and calibrated exactly against them (see below) before
being trusted for a References-2.0-era recount. Losing the tool again would
mean repeating that reconstruction.

## Rules

- **Word count**, not lines — `wc -w`-equivalent whitespace tokenization.
- **Code and comments counted separately** — comment density is an authoring-
  style choice, not a grammar-complexity signal; conflating the two would let
  whichever project comments less look artificially smaller.
- **AST-based comment/code split, never regex** — a comment is whatever
  `ts.getLeadingCommentRanges` attaches to a token.
- **Committed source only** — never a bundled/minified/generated build.
  Lima: `js/src/`. js-yaml: its own `src/`, never `dist/`.
- **Core vs. References: what each entry point actually reaches, not file
  boundaries.** A shared file (`value.ts`, `core.ts`, `scalars.ts`,
  `block.ts`, `flow.ts`) contributes only the top-level declarations a given
  entry point reaches — not the whole file. Four References 2.0 §2.4
  source-position helpers that `parseCore` never executes —
  `stripCommentKeepEscapes`, its `commentStart` reader, and `physicalRaw` (only reached inside a
  `wantSource` branch that is always false on the `parseCore` path) and
  `rawOffsetOf` (behind an early `source === undefined` return) — live in
  shared parser files but count as References. `inlineSource` and
  `elementSource` stay in Core: `parseCore` does call them, they just
  return `undefined` immediately when there is no positioned source. Outline-only
  reporting helpers are excluded from both implementation buckets.
- **js-yaml scope: `load()`'s transitive imports only** — parser,
  constructor, and every schema and tag module statically reachable from
  `load()`. `schema.ts` imports all four exposed schemas' tag modules
  (`FAILSAFE`/`JSON`/`CORE`/`YAML11`), so all 21 are counted regardless of
  which schema is the runtime default (`CORE_SCHEMA`). Not
  `dump()`/serialization (Lima has no equivalent), not the `dist/` bundle
  (bundler boilerplate and stripped comments would bias the comparison), not
  the `legacy_map.ts`/`real_map.ts` tag variants, which are only re-exported
  from `index.ts` and never reached from `load()`.
- **Spec word counts**: `wc -w` on the raw specification Markdown.

## Running it

```bash
# From js/, print each counted module and its contribution.
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket lima-2-core
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket js-yaml-load
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket lima-2

# spec word counts
wc -w ../docs/lima-core-1.0-spec.md ../docs/lima-references-2.0-spec.md
```

The manifest lists the Lima 2.0 Core modules and selects declarations by name in shared
modules. A shared declaration counts in full, including optional branches and hooks inside
it. The js-yaml entries count whole load-path modules, including methods shared with the
writer in tag definitions. The published package embeds those TypeScript sources in its
source map. The `typescript_2.reader_words` facts use these two buckets.

`lima-core-1.0` and `lima-references-2.0-additions` are additive: the
"Lima Core + References 2.0" column is their sum, not `lima-core-1.0`
counted twice. `lima-references-2.0-additions` deliberately excludes the
References-1.0-only internals of `references.ts` (`resolveTree`,
`isReferenceFreeP`, its own `parseReferences`, etc.) — those ship internally
for the frozen 1.0 conformance suite but are not reachable from the current
public API (`references2.ts`'s `parse`/`parseReferences`), so they aren't
part of "the current public implementation" this table measures.

## Current reproduced values

Current as of Core <!-- facts:language.core_version -->1.3<!-- /facts --> and `@limaformat/lima` <!-- facts:packages.version -->0.9.0<!-- /facts --> (References
<!-- facts:language.references_version -->2.1<!-- /facts --> corpus at <!-- facts:corpus.default.references_cases -->156<!-- /facts --> cases).

| Measurement | Words |
|---|---:|
| Lima Core <!-- facts:language.core_version -->1.3<!-- /facts --> specification | <!-- facts:word_counts.specifications.lima_core -->12,300<!-- /facts --> |
| Lima References <!-- facts:language.references_version -->2.1<!-- /facts --> specification | <!-- facts:word_counts.specifications.lima_references -->3,281<!-- /facts --> |
| Lima Core implementation code | <!-- facts:word_counts.implementations.lima_core_code -->9,527<!-- /facts --> |
| Lima Core implementation comments | <!-- facts:word_counts.implementations.lima_core_comments -->5,991<!-- /facts --> |
| Lima References additions code | <!-- facts:word_counts.implementations.lima_references_code -->4,359<!-- /facts --> |
| Lima References additions comments | <!-- facts:word_counts.implementations.lima_references_comments -->1,582<!-- /facts --> |
| npm tarball (`@limaformat/lima` <!-- facts:packages.version -->0.9.0<!-- /facts -->) | <!-- facts:package_sizes.lima_npm_tarball_bytes -->84,279<!-- /facts --> bytes (<!-- facts:package_sizes.lima_npm_tarball_kilobytes_decimal -->84.3<!-- /facts --> KB) |

## Calibration

No word-count script was ever committed before this one (verified via
`git log --all --diff-filter=A --name-only`), so this one was built from
scratch and validated against the historical, documented numbers before
being trusted:

| | Documented (pre-References-2.0) | This tool |
|---|---:|---:|
| Lima Core, code (at commit `a297814`) | 5,292 | 5,292 |
| Lima Core, comments (at commit `a297814`) | 2,398 | 2,398 |
| js-yaml 5.2.3, code | 11,787 | 11,787 |
| js-yaml 5.2.3, comments | 2,144 | 2,144 |
| YAML 1.2.2 spec (words) | 21,961 | 21,961 |
| JSON/RFC 8259 spec (words) | 3,998 | 3,998 |
| TOML spec (words) | 4,254 | 4,254 |

All exact matches. The js-yaml/YAML/JSON/TOML rows are pinned, external
sources independent of Lima's own history, so they're reproducible today
exactly as run with the commands above. The two Lima Core rows needed
`js/src/` as it existed at commit `a297814` (the last commit to touch these
numbers) — reconstructed as a `lima-core-1.0`-shaped bucket by hand, not
re-run automatically, since that historical file layout no longer exists on
disk to point `--root` at.

## Judgment calls without a historical precedent

The current codebase has a dual-builder split (`nativeBuilder` in
`core.ts`, used by `parseCore()`, vs. `positionedBuilder` in `scalars.ts`,
used only by `parseCoreWithPositions()`, which only the References layer
calls) that didn't exist at the calibration commit — there was a single
unified builder there, so `parseCore()` itself used to build via the same
`LimaValue` constructors (`LNull`/`LBool`/...) that are now References-only.
Applying the documented "actual imports, not file boundaries" rule to this
newer architecture is a first-time application, not a re-derivation of an
already-calibrated case:

- `depthOfPositioned`, `parseCoreWithPositions`, `toNativeFromPositioned`,
  `positionedBuilder`, `hasActiveReferences2` moved from Core to the
  References-2.0-additions bucket — none are reachable from `parseCore()`.
- `toNative` (in `core.ts`) is excluded from **both** buckets — it's dead
  code (no caller anywhere, including tests), the same treatment the
  original methodology gave `isScalar`/`deepCopy`/`computeDepth` when they
  were discovered unused (commit `a297814`). Not fixed in `core.ts` itself
  here — flagged as a separate finding for whoever next touches that file.
- `core.ts`'s and `index.ts`'s module doc comments describe more than one
  entry point at once (Core and References together) and aren't cleanly
  attributable to one bucket — excluded from both, the same way `index.ts`'s
  doc comment turned out to be excluded in the calibration (only its bare
  `export { parseCore, ... }` line counted towards Core, not the file's
  explanatory comment above it). `core.ts`'s `parseCoreGeneric` has the same
  problem one level down — its own doc comment, not the module one —
  handled via `stripComments` in the manifest.

These are reasoned, but not independently calibrated. Revisit if the
dual-builder split changes shape again.

## Package size

Scripted by `scripts/facts.ts`: from `js/`, first run `bun run build`, then
the facts script runs `npm pack --ignore-scripts --dry-run --json` and reads
`.size`. For `@limaformat/lima` <!-- facts:packages.version -->0.9.0<!-- /facts --> that is <!-- facts:package_sizes.lima_npm_tarball_bytes -->84,279<!-- /facts --> bytes, i.e. <!-- facts:package_sizes.lima_npm_tarball_kilobytes_decimal -->84.3<!-- /facts --> KB (decimal, the
same unit as the js-yaml figure below). The installed, exactly pinned
js-yaml <!-- facts:word_counts.implementations.js_yaml_version -->5.2.3<!-- /facts --> dependency is packed with the same command and measures
<!-- facts:package_sizes.js_yaml_npm_tarball_bytes -->338,050<!-- /facts --> bytes (<!-- facts:package_sizes.js_yaml_npm_tarball_kilobytes_decimal -->338<!-- /facts --> KB). The
ratio is approximately <!-- facts:package_sizes.js_yaml_ratio_to_lima -->4<!-- /facts -->×. Historical releases: 0.6.0 added ~5 KB for Core 1.1's structure
checks and its changelog, over 0.5.1's 55.7 KB; 0.5.0 had dropped ~6 KB by
excluding the internal References 1.0 resolver from the build, and was
53.4 KB; 0.4.0 was 59.3 KB.)
