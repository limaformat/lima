# Frontmatter samples

Hand-authored, not scraped — each file is written to match a real
static-site-generator/CMS convention (Jekyll, Hugo, Astro, Next.js/MDX,
Docusaurus, Eleventy, Gatsby-style headless CMS, generic docs sites) as it
is actually used in the wild, not a synthetic worst case. Plain YAML text
(no `---` delimiters, no surrounding Markdown body) — each file is exactly
what would sit between the frontmatter fences.

The [benchmark](../../js/bench/vs-yaml.ts) compares reader speed. The
[compatibility report](../../compat/src/run.ts) compares the values of these fixtures with its
lenient settings. The strict Lima 2.1 [differential test](../../compat/test/frontmatter.test.ts)
also covers forms that strict Core rejects, including the space-separated Jekyll timestamp.
Doubled apostrophes in single quotes and literal block clip both read the YAML way.

| File | Convention | Notable construct |
|---|---|---|
| `01-jekyll-minimal` | Jekyll | space-separated date + UTC offset |
| `02-hugo-post` | Hugo | block sequences, `draft` flag |
| `03-astro-content-collection` | Astro content collections | plain ISO dates |
| `04-nextjs-mdx-post` | Next.js/MDX | nested `author`/`ogImage` mappings |
| `05-docusaurus-doc` | Docusaurus docs | flow sequence of keywords |
| `06-eleventy-post` | Eleventy | permalink path with slashes |
| `07-gatsby-contentful-style` | Headless CMS | nested `seo` mapping, ISO datetimes |
| `08-multi-author-collaborative` | — | block sequence of mappings + flow sequence |
| `09-docs-page-non-blog` | Generic docs | non-blog shape (`order`, `deprecated`) |
| `10-recipe-structured-content` | — | numeric-heavy nested mapping |
| `11-minimal-title-only` | — | smallest possible realistic case |
| `12-seo-social-heavy` | — | deeply nested `openGraph`/`twitter` |
| `13-boolean-flags-heavy` | Hugo/Docusaurus-style config | many boolean scalars |
| `14-special-characters-quoted` | — | `\"` escape, doubled apostrophe |
| `15-flow-style-compact` | — | flow mappings/sequences, URL value |
| `16-long-description-block-scalar` | — | `\|` block scalar body |
