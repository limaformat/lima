# Writing front matter

Front matter holds the fields a site uses to publish a page. Write these lines between the Markdown
file's front matter fences. The application passes the enclosed text to Lima.

```lima
title: A morning in Lisbon
published: 2026-11-02
draft: false
tags: [travel, photography]
place:
  city: Lisbon
  country: Portugal
gallery:
  - file: harbour.jpg
    caption: The harbour at dawn
summary: |-
  Photographs from the harbour
  ^^and the hills above it.
```

`title` is text, `published` is an instant at midnight UTC and `draft` is a boolean. Indentation groups
the fields of `place`. A dash starts each item in `gallery`. The `^^` line joins the preceding line
with a space, so `summary` reads “Photographs from the harbour and the hills above it.” Use `|` to
keep a final line break or `|-` to strip it.

## Choosing the value a reader gets

| Write | Value |
| --- | --- |
| `country: NO` | The string `"NO"`. |
| `draft: true` | A boolean. Quote `"true"` for text. |
| `edition: "09"` | A string with its leading zero. For the number write `9`. Bare `09` raises an error. |
| `published: 2026-11-02T09:00:00+01:00` | An instant at `08:00:00Z` on that day. Include seconds and the zone. |
| `version: 1.2.2024` | Text. Dotted and slash dates stay strings. |
| `note: 'It''s ready'` | The string `"It's ready"`. |
| `label: null`, `label: ~` or a bare `label:` with no children | A null value. |

Indent with spaces. A `#` starts a comment at the beginning of a value or after a space or tab.
`link: /guide#dates` keeps the fragment. Quote `"Guide #1"` to keep a space and hash together.
Quote a key that contains spaces or punctuation such as `/`.

## Reusing a field

```lima
place: Lisbon
title: Notes from ${place}
example: "Notes from $${place}"
```

With `parse`, `title` reads “Notes from Lisbon”. The doubled dollar keeps `${place}` literal in `example`. A host can also supply a
value such as `author` for `$(author)`. With `parseCore` all token spellings stay literal.

[Language guide](guide.md) · [YAML migration table](migrating-from-yaml.md) · [Specification](lima-spec.md)
