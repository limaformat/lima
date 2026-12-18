# Using Lima with a static site generator

A site's Markdown pipeline decides where front matter starts and ends. Give the enclosed string to
`parseCore` for YAML-style fields, or to `parse` for document references and caller-supplied partials.
Both entry points are strict by default. Keep the Markdown body for the renderer. The repository
ships the parser, VS Code extension and language server, and an engine for gray-matter, which Eleventy
uses. Adapters for other site generators are prospective.

## Eleventy

Eleventy passes `setFrontMatterParsingOptions` to gray-matter, so the engine of the TypeScript package
reads front matter as Lima there. With `language: 'lima'` it reads every file. Without it, a file reads as
Lima when its opening fence is `---lima`, and as YAML otherwise. [Eleventy front matter parsing](https://www.11ty.dev/docs/data-frontmatter-customize/) · [The gray-matter engine](../js/README.md#read-and-write-front-matter-with-gray-matter)

```js
import { limaEngine } from '@limaformat/lima/gray-matter'

export default function (eleventyConfig) {
  eleventyConfig.setFrontMatterParsingOptions({ engines: { lima: limaEngine() }, language: 'lima' })
}
```

## Astro

A custom Content Loader can read source files, split their front matter and pass it to Lima. The
`file()` loader also accepts a custom parser for data files. Ordinary Markdown collections already
have their front matter parsed by Astro, so using Lima there requires control over the file-loading
step. [Astro Content Loader API](https://docs.astro.build/en/reference/content-loader-reference/)

## Hugo

Hugo recognises JSON, TOML and YAML front matter. A preprocessor can read Lima and emit a format Hugo
accepts before the build. The TypeScript package and the Go module
`github.com/limaformat/lima/go/v2` implement Lima 2.3.
[Hugo front matter](https://gohugo.io/content-management/front-matter/)

## Jekyll

Jekyll expects YAML front matter. A build step can resolve Lima metadata and write YAML into a
staging tree for Jekyll. For GitHub Pages, run that step in a build you control and publish the
generated site. [Jekyll front matter](https://jekyllrb.com/docs/front-matter/) · [Jekyll plugins](https://jekyllrb.com/docs/plugins/)

For a site already using YAML, start by checking the fields your generator consumes, especially
timestamps and multiline strings. [YAML migration guide](migrating-from-yaml.md)
