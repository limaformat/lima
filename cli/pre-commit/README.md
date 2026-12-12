# lima-pre-commit

A [pre-commit](https://pre-commit.com) hook for
[`lima check`](https://github.com/limaformat/lima/blob/main/cli/README.md), which reads the front matter of Markdown
files as [Lima](https://github.com/limaformat/lima#readme) reads it and reports what Lima rejects and what it reads
differently from what the author likely meant.

```yaml
repos:
  - repo: https://github.com/limaformat/lima-pre-commit
    rev: v2.1.0
    hooks:
      - id: lima-check
```

The hook checks the staged files whose names end in `.md`, `.markdown` or `.mdx`, in any case of these letters, and
no other file. An error fails the commit, and a warning does not. The options of the command stand in `args`, which
end with `--`:

```yaml
      - id: lima-check
        args: ['--fail-on-warnings', '--exclude=content/drafts', '--']
```

An excluded directory holds for a staged file in it. What the hook checks, what it reports and how pre-commit
installs it is in the README of the command, under
[pre-commit](https://github.com/limaformat/lima/blob/main/cli/README.md#pre-commit).

This repository is a mirror. Each of its tags `v<version>` is the hook of `@limaformat/cli@<version>`, so
`pre-commit autoupdate` moves `rev` to the newest release of the command. Its files come from
[`cli/pre-commit`](https://github.com/limaformat/lima/tree/main/cli/pre-commit) of
[limaformat/lima](https://github.com/limaformat/lima), where issues and changes belong.

## License

ISC — see [LICENSE](LICENSE).
