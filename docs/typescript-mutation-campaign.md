# Lima 2.1 TypeScript mutation campaign

| Campaign | Mutants | Killed | Equivalent | Unreviewed survivors | Campaign time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Lima 2.1 | 941 | 906 | 35 | 0 | 459.8 s |
| Lima 2.0 | 885 | 851 | 34 | 0 | 336.7 s |

The first row is the campaign before the 2.1.0 release, run on the tree that this row was written into. No mutant of it survived unreviewed, and it needed no new test and no new equivalence entry. The second row is the campaign of the 2.0.0 release commit, kept as history. Each Linux run used Bun 1.4.5 and covered 100% of source lines and functions.

The first campaign had 784 mutants. Ninety of them survived the original tests. The new cases killed 49 of them and the other 41 were equivalent. Removing the evaluation cache also made the interpolation growth test time out. A small test now catches that regression by counting allocated nodes.

## Reproducing the measurement

Run `./check.sh --release` for the full gate and one serial campaign. The ordinary gate runs `bun js/scripts/mutation.ts --baseline`: it validates the inventory and the equivalence entries, and runs the unmutated tests in the campaign's copy. To inspect the individual IDs, run `bun js/scripts/mutation.ts --list`.
Use `bun js/scripts/mutation.ts --file js/src/writer.ts` to run the campaign for the writer alone.

The driver walks executable syntax in `js/src` with the repository's TypeScript compiler API. It flips comparison boundaries and equality, swaps logical operators, removes negations, reverses unit offsets and drops postfix updates whose values are consumed. It also removes standalone calls and bare returns, raises named numeric constants and empties numeric tables. Each table contributes one mutant, including the generated Unicode ranges. Comments and type declarations contribute none.

Each run starts with a passing baseline in a temporary copy. The copy is the working tree as Git lists it, every tracked file and every new file that no ignore rule covers, so a test finds whatever it reads. Two paths stay out. `js/bunfig.toml` demands full coverage of every Bun run, which a single test file or a mutant with a loop guard does not reach. `js/node_modules` is linked into the copy, whether the checkout holds the dependencies or links to them. For each edit, the driver runs the expansion tests first and the Lima conformance corpus of the checkout if they pass. Each stage starts a fresh Bun process. A mutant that passes both gets a fresh package build and the complete JS suite. A failing test identifies the kill. The driver checks passing test counts against the baseline. Unclassified process failures and wall-clock timeouts stop the campaign.

The copy caps each indexed `for` or `while` loop at 131,072 iterations per invocation. This lets a test report a stalled scanner or graph walk without relying on machine speed. Thirteen of the kills in the 2.1 run reached that guard, and eleven in the 2.0 run. The driver also runs every listed equivalent and rejects obsolete entries. Each entry identifies the file, position, operator and a digest of its source context. [Equivalence reasons](../js/scripts/mutation-equivalents.json)

## Cases added to the shared corpus

| Behaviour checked | Case |
| --- | --- |
| A literal body keeps spaces and tabs beyond its indentation. | [block-scalar-trailing-whitespace](../corpus/lima-2/block-scalar-trailing-whitespace.json) |
| A self alias stays unresolved when a field lookup needs its outer kind. | [cyclic-alias-as-field-owner](../corpus/lima-2/cyclic-alias-as-field-owner.json) |
| Invalid local or offset components recover as strings, including an offset that crosses the UTC year limit. | [date-components-validated-before-offset](../corpus/lima-2/date-components-validated-before-offset.json) |
| The string limit applies to the decoded apostrophes in a quoted scalar. | [decoded-quoted-string-over-limit](../corpus/lima-2/decoded-quoted-string-over-limit.json) |
| U+0080, U+0800 and U+10000 each use the longer UTF-8 width at their respective boundaries. | [document-utf8-width-boundaries](../corpus/lima-2/document-utf8-width-boundaries.json) |
| Two deepest paths tie and the earlier insertion supplies the limit diagnostic. | [equal-deepest-insertions](../corpus/lima-2/equal-deepest-insertions.json) |
| An eight-digit escape accepts U+10FFFF and a surrogate escape rejects U+DFFF. | [escape-unicode-upper-endpoints](../corpus/lima-2/escape-unicode-upper-endpoints.json) |
| Scanning U+FFFF leaves the following flow comma visible. | [flow-comma-after-last-bmp-scalar](../corpus/lima-2/flow-comma-after-last-bmp-scalar.json) |
| A hash at the end of a quoted item key stays inside the key. | [hash-before-object-item-key-close](../corpus/lima-2/hash-before-object-item-key-close.json) |
| The separator and empty final element bring an array replacement exactly to the limit. A later suffix causes the overflow. | [interpolate-array-exactly-at-string-limit](../corpus/lima-2/interpolate-array-exactly-at-string-limit.json) |
| An isolated U+DFFF reports its physical line after CRLF. | [invalid-document-last-low-surrogate](../corpus/lima-2/invalid-document-last-low-surrogate.json) |
| A hard failure in a mapping member blocks a self-copy at an earlier line. | [mapping-self-copy-blocked-by-member](../corpus/lima-2/mapping-self-copy-blocked-by-member.json) |
| A mapping inside a supplied array consumes a level of depth and reports the failing member path. | [partial-array-element-depth-excess](../corpus/lima-2/partial-array-element-depth-excess.json) |
| Supplied instants accept both the first and the last permitted year. | [partial-instant-year-endpoints](../corpus/lima-2/partial-instant-year-endpoints.json) |
| Keeping the spelling of a cycle in recovery can overflow a string at its successful substitution. | [retained-cycle-exceeds-string-limit](../corpus/lima-2/retained-cycle-exceeds-string-limit.json) |
| The endpoints of the specified whitespace ranges exercise the boundary around a boolean spelling. | [trim-whitespace-range-ends](../corpus/lima-2/trim-whitespace-range-ends.json) |
| Uppercase Z can start and continue a key used in a reference. | [uppercase-ascii-key-range-end](../corpus/lima-2/uppercase-ascii-key-range-end.json) |

## JavaScript checks

- Diagnostic assertions distinguish an unclosed quote from trailing text, identify both surrogate endpoints and check hints for malformed keys. [Diagnostic tests](../js/test/errors.test.ts)
- Outline assertions retain physical references after an expansion limit, clear unverifiable spans and preserve a later recovery diagnostic after an earlier strict error. [Outline tests](../js/test/outline.test.ts)
- Expansion tests count allocations, backing collection visits and repeated cycle lookups. A separate assertion checks that recovery detects an oversized string before joining it. [Expansion tests](../js/test/expansion.test.ts)
