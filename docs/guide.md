# Lima guide

Lima reads a single mapping of metadata. The host supplies the text between front matter delimiters.
Use `parseCore` to read existing YAML-style fields. Use `parse` when a page should also be able to
refer to its own fields or to values supplied by the host. Both readers are strict by default.
[Install the TypeScript package](../js/README.md#install-and-parse)

## Keys, lists and mappings

```lima
title: A field guide
og:title: Field notes
cover/photo: jetty.jpg
contributors:
  - name: Ada
    roles: [writer, editor]
  - name: Lee
details: {language: en, draft: false}
```

Separate key and value with a colon followed by a space or tab. A colon at the end of a block line
opens a field whose value can follow below it. A bare key with no children reads as null. Unquoted
names begin with a Unicode letter, number or underscore. They can also contain combining marks,
`:`, `-`, `*`, `·` and `/` after the first character, as `og:title` and `cover/photo` do. Quotes let
you use spaces or other punctuation, as in `"cover photo"`.
Keys are case-sensitive and each decoded key can occur only once in its mapping.

Indent block members with spaces and align siblings. A sequence of dash items can also start in the
same column as its key. A sequence item can hold a mapping, as `contributors` does. Each later key
of that mapping aligns with its first key. A sequence cannot directly contain another sequence.
Inline collections close on the same line. A flow sequence can contain flow mappings, as in
`people: [{name: Ada}, {name: Lee}]`. Write deeper structure in block form.

## Strings and comments

```lima
title: Don't panic # editorial note
language: C#
subtitle: 'The reader''s guide'
path: 'docs\index'
label: "Section\tA"
```

The title is `Don't panic`. An apostrophe inside plain text is ordinary. Outside quotes, a hash starts
a comment at the beginning of the value or after a space or tab. The hash in `C#` is part of the word.
A backslash is literal in plain text and single quotes. Double an apostrophe to include it in a
single-quoted string. Double quotes support `\\`, `\"`, `\/`, `\n`, `\r`, `\t`, `\b`, `\f` and the
Unicode escapes `\xHH`, `\uHHHH` and `\UHHHHHHHH`. Each escape must encode a Unicode scalar value.

### Multiline text

```lima
caption: |
  Along the pier
  at low tide.
summary: |-
  Along the pier
  ^^at low tide.
```

`caption` contains `"Along the pier\nat low tide.\n"`. In `summary` the `^^` at the start of the
dedented line joins the words with a space, giving `"Along the pier at low tide."`. An empty line
interrupts a join. Both headers discard trailing empty lines. For a nonempty result `|` appends one
final line break and `|-` appends none. Trailing spaces in the body survive. A comment about a block
belongs on the line above its header.

## Scalar types

| Unquoted value | Reading in strict Core |
| --- | --- |
| `true`, `false` | Boolean. `yes`, `no`, `on`, `off` and `NO` are text. |
| `null`, `~` | Null. |
| `42`, `-7`, `.5`, `1e3` | Safe integer or finite floating-point number. |
| `2024-03-01` | Instant at UTC midnight. |
| `2024-03-01T09:00:00+02:00` | Instant at `2024-03-01T07:00:00Z`. |
| `01.03.2024`, `2024/03/01` | Text, including when a time follows. |
| `True`, `NULL`, `+42`, `09`, `.inf` | Error. Quote for text or choose the Lima spelling for the intended value. |
| `2024-03-01T09:00Z`, `2024-03-01 09:00:00` | Date error. Supply `T`, seconds and an explicit zone, or quote the text. |

Quote a scalar to preserve its spelling as text. Date components must form a real calendar day.
Numeric overflow, underflow to zero and integers outside the safe range are errors.
[All scalar spellings](lima-spec.md#6-scalar-conversion)

## References and partials

```lima
city: Oslo
fare: 12.50
ticket: {city: ${city}, fare: ${fare}}
caption: Fare for ${ticket.city} is ${ticket.fare}
example: $${fare}
```

With `parse`, `ticket.fare` is the number `12.5`. In `caption` it interpolates as `12.50`, preserving
the document spelling. An unquoted standalone reference copies the selected value, including a whole mapping or
sequence. A scalar sequence interpolates as text separated by a comma and space. A mapping cannot be
interpolated into a string.

Lookups can point forward. Dots select mapping members, and a slash belongs to a name: `${cover/photo}`
reaches the key `cover/photo`, and a partial can have a slash in its name.
For example, the caller supplies the value used by `byline` here.

```ts
import { parse } from '@limaformat/lima'

const page = parse('byline: $(people/editor.name)', {
  partials: { 'people/editor': { name: 'Ada' } },
})
// page.byline is "Ada".
```

`$$` produces a literal dollar in active text, so `example` is the string `${fare}`. Tokens are active in plain, quoted and block values.
With `fare: 12.50`, `copy: "${fare}"` gives the string `"12.50"`. In double quotes a dollar
produced by an escape stays literal, so `"\u0024{fare}"` gives `${fare}`. Keys, comments and supplied partials have no active tokens. In Core mode `${city}`, `$(author)` and `$$` are all ordinary text.

## Limits and diagnostics

Lima bounds the original document (<!-- facts:typescript_2.limits.document_bytes -->65,536<!-- /facts --> UTF-8 bytes),
top-level entries, key and string lengths, container depth, partials and expanded result size. Resolution
allows up to <!-- facts:typescript_2.limits.reference_edges -->8<!-- /facts --> lookup edges along a dependency path.
[Resource limits and how they are counted](lima-spec.md#7-resource-limits)

For a bad document the parser throws a `LimaError`. For example, `draft: True` reports
`UNSUPPORTED_YAML` on that line. Quoting the word preserves the text. Writing `draft: true` gives a
boolean. Use `strict: false` only when you want the specified recoveries, such as a duplicate key's
last value winning. Pass `onWarning` to receive warnings: every recovery warns, so a call without a
warning returns what strict mode returns. Limits still apply. The error table specifies which conditions
recover and which always throw. [Diagnostics](lima-spec.md#10-diagnostics)

[YAML migration table](migrating-from-yaml.md) · [JavaScript options, errors and editor API](../js/README.md) · [Lima specification](lima-spec.md)
