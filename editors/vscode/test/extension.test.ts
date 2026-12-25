import { expect, mock, test } from "bun:test";
import type { RangeLike } from "../../shared/finding-range.js";
import {
  assertQuotedFloats,
  cliFloatWarnings,
  floatDocuments,
  FLOAT_SPELLING_CODE,
  wholeDocument,
} from "../../shared/test-fixtures/float-spelling.js";
import { acceptancePages, offered, yamlPages } from "../../shared/test-fixtures/yaml-fixes.js";

type Provider = Record<string, (...args: unknown[]) => unknown>;

let hoverProvider: Provider | undefined;
let definitionProvider: Provider | undefined;
let semanticTokensProvider: Provider | undefined;
let codeActionsProvider: Provider | undefined;
let hoverSelector: unknown;
let definitionSelector: unknown;
let semanticTokensSelector: unknown;
let semanticTokensLegend: unknown;
let codeActionsSelector: unknown;
let codeActionsMetadata: unknown;
let strict = true;
let enabled = true;
let openDocument: ((document: unknown) => void) | undefined;
const published = new Map<string, unknown[]>();

const disposable = { dispose() {} };

class Range {
  constructor(
    readonly startLine: number,
    readonly startCharacter: number,
    readonly endLine: number,
    readonly endCharacter: number,
  ) {}
  get start() { return { line: this.startLine, character: this.startCharacter }; }
  get end() { return { line: this.endLine, character: this.endCharacter }; }
}

class CodeActionKind {
  static readonly QuickFix = new CodeActionKind("quickfix");
  constructor(readonly value: string) {}
  contains(other: CodeActionKind) {
    return this.value === other.value || other.value.startsWith(`${this.value}.`);
  }
}

class WorkspaceEdit {
  readonly replacements: { uri: string; range: Range; newText: string }[] = [];
  replace(uri: { toString(): string }, range: Range, newText: string) {
    this.replacements.push({ uri: uri.toString(), range, newText });
  }
}

mock.module("vscode", () => ({
  Range,
  CodeActionKind,
  WorkspaceEdit,
  CodeAction: class CodeAction {
    constructor(readonly title: string, readonly kind: CodeActionKind) {}
  },
  MarkdownString: class MarkdownString {
    constructor(readonly value: string) {}
  },
  Hover: class Hover {
    constructor(
      readonly contents: { value: string },
      readonly range: unknown,
    ) {}
  },
  DiagnosticSeverity: { Error: 0, Warning: 1 },
  SemanticTokensLegend: class SemanticTokensLegend {
    constructor(
      readonly tokenTypes: string[],
      readonly tokenModifiers: string[],
    ) {}
  },
  SemanticTokensBuilder: class SemanticTokensBuilder {
    private readonly tokens: number[][] = [];
    push(...token: number[]) {
      this.tokens.push(token);
    }
    build() {
      return this.tokens;
    }
  },
  Diagnostic: class Diagnostic {
    source?: string;
    code?: string;
    constructor(
      readonly range: unknown,
      readonly message: string,
      readonly severity: number,
    ) {}
  },
  Location: class Location {
    constructor(
      readonly uri: unknown,
      readonly range: unknown,
    ) {}
  },
  languages: {
    createDiagnosticCollection: () => ({
      ...disposable,
      set: (uri: { toString(): string }, diagnostics: unknown[]) =>
        published.set(uri.toString(), diagnostics),
      delete: (uri: { toString(): string }) => published.delete(uri.toString()),
    }),
    registerHoverProvider: (selector: unknown, provider: Provider) => {
      hoverSelector = selector;
      hoverProvider = provider;
      return disposable;
    },
    registerDefinitionProvider: (selector: unknown, provider: Provider) => {
      definitionSelector = selector;
      definitionProvider = provider;
      return disposable;
    },
    registerCodeActionsProvider: (selector: unknown, provider: Provider, metadata: unknown) => {
      codeActionsSelector = selector;
      codeActionsProvider = provider;
      codeActionsMetadata = metadata;
      return disposable;
    },
    registerDocumentSemanticTokensProvider: (
      selector: unknown,
      provider: Provider,
      legend: unknown,
    ) => {
      semanticTokensSelector = selector;
      semanticTokensProvider = provider;
      semanticTokensLegend = legend;
      return disposable;
    },
  },
  workspace: {
    textDocuments: [],
    onDidChangeTextDocument: () => disposable,
    onDidOpenTextDocument: (listener: (document: unknown) => void) => {
      openDocument = listener;
      return disposable;
    },
    onDidCloseTextDocument: () => disposable,
    onDidChangeConfiguration: () => disposable,
    getConfiguration: () => ({
      get: (setting: string, fallback: boolean) => {
        if (setting === "diagnostics.strict") return strict;
        if (setting === "diagnostics.enable") return enabled;
        return fallback;
      },
    }),
  },
}));

test("activate registers hover, definition, code action and semantic token providers", async () => {
  const { activate } = await import("../src/extension.js");
  const subscriptions: unknown[] = [];

  activate({ subscriptions } as never);

  const expectedSelector = [
    { language: "lima" },
    { language: "markdown" },
    { language: "mdx" },
  ];
  expect(hoverSelector).toEqual(expectedSelector);
  expect(definitionSelector).toEqual(expectedSelector);
  expect(semanticTokensSelector).toEqual(expectedSelector);
  expect(codeActionsSelector).toEqual(expectedSelector);
  expect(codeActionsMetadata).toEqual({ providedCodeActionKinds: [CodeActionKind.QuickFix] });
  expect(semanticTokensLegend).toEqual({
    tokenTypes: ["property", "comment", "operator", "variable"],
    tokenModifiers: [],
  });
  expect(hoverProvider?.provideHover).toBeFunction();
  expect(definitionProvider?.provideDefinition).toBeFunction();
  expect(codeActionsProvider?.provideCodeActions).toBeFunction();
  expect(subscriptions).toHaveLength(12);

  const document = {
    uri: { toString: () => "file:///strict.lima" },
    languageId: "lima",
    version: 1,
    getText: () => "title: first\ntitle: second\nref: ${title}\nliteral: $${title}\n",
  };
  const position = { line: 2, character: 8 };
  const hover = hoverProvider?.provideHover(document, position) as {
    contents: { value: string };
  };
  expect(hover.contents.value).toContain("configured strict mode");
  expect(
    definitionProvider?.provideDefinition(document, position),
  ).toBeNull();

  const escaped = { line: 3, character: 10 };
  expect(hoverProvider?.provideHover(document, escaped)).toMatchObject({
    contents: { value: expect.stringContaining("literal dollar") },
  });
  expect(definitionProvider?.provideDefinition(document, escaped)).toBeNull();

  strict = false;
  expect(
    definitionProvider?.provideDefinition(document, position),
  ).not.toBeNull();
});

/** A document as the extension reads it. */
function textDocument(uri: string, languageId: string, text: string) {
  const lines = text.split(/\r\n|\r|\n/);
  return {
    uri: { toString: () => uri },
    languageId,
    version: 1,
    lineCount: lines.length,
    getText: () => text,
    lineAt: (line: number) => ({ text: lines[line] }),
  };
}

test("Lima diagnostics reach the editor with code, line and hint", async () => {
  strict = true;
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  openDocument?.(textDocument("file:///yaml.lima", "lima", "note: *new*\n"));
  expect(published.get("file:///yaml.lima")).toMatchObject([
    {
      code: "UNSUPPORTED_YAML",
      source: "lima",
      severity: 0,
      message: expect.stringContaining("Quote the value"),
      range: { startLine: 0, startCharacter: 0 },
    },
  ]);

  // in front matter, the line counts from the start of the Markdown file
  openDocument?.(
    textDocument("file:///post.md", "markdown", "---\ntitle: ok\nbody: >\n---\n# Post\n"),
  );
  expect(published.get("file:///post.md")).toMatchObject([
    { code: "UNSUPPORTED_YAML", range: { startLine: 2 } },
  ]);

  // front matter that never closes gets one finding at its opening fence
  openDocument?.(textDocument("file:///unclosed.md", "markdown", "---\ntitle: ok\nbody: >\n"));
  expect(published.get("file:///unclosed.md")).toMatchObject([
    {
      code: "frontmatter/unclosed",
      source: "lima",
      severity: 0,
      message: expect.stringContaining("Close the front matter with a line ---"),
      range: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 3 },
    },
  ]);

  openDocument?.(
    textDocument("file:///ok.lima", "lima", "link: https://example.org/x#top\nauthor: # who\n  name: Alice\n"),
  );
  expect(published.get("file:///ok.lima")).toEqual([]);
});

test.each([true, false])("VS Code float diagnostics and quick fixes with strict = %s", async (setting) => {
  strict = setting;
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  for (const fixture of floatDocuments) {
    const { uri, languageId, text, coreCode } = fixture;
    const document = textDocument(uri, languageId, text);
    openDocument!(document);
    const diagnostics = published.get(uri) as { code: string; severity: number }[];
    const expected = cliFloatWarnings(fixture).map(({ range: { start, end }, code, message, spelling }) => ({
      diagnostic: { code, message, source: "lima", severity: 1,
        range: new Range(start.line, start.character, end.line, end.character) },
      newText: `"${spelling}"`,
    }));
    expect(diagnostics.filter(({ code }) => code === FLOAT_SPELLING_CODE)).toEqual(
      expected.map(({ diagnostic }) => diagnostic),
    );
    if (coreCode) {
      expect(diagnostics.find(({ code }) => code === coreCode)?.severity).toBe(
        coreCode === "DUPLICATE_KEY" && !strict ? 1 : 0,
      );
    }

    const range = wholeDocument(text);
    const actions = (at: RangeLike = range, only = CodeActionKind.QuickFix, doc = document) =>
      codeActionsProvider!.provideCodeActions(doc, at, { diagnostics, only }) as { edit: WorkspaceEdit }[];
    const result = actions();
    expect(result).toEqual(expected.map(({ diagnostic, newText }) => ({
      title: "Quote the value", kind: CodeActionKind.QuickFix, isPreferred: true, diagnostics: [diagnostic],
      edit: { replacements: [{ uri, range: diagnostic.range, newText }] },
    })));
    const quoted = assertQuotedFloats(fixture, result.flatMap(({ edit }) => edit.replacements));

    if (expected.length > 0) {
      const { start, end } = expected[0].diagnostic.range;
      expect(actions({ start, end: start })).toEqual(result.slice(0, 1));
      expect(actions({ start: end, end })).toEqual([]);
      expect(actions(range, new CodeActionKind("refactor"))).toEqual([]);
      expect(actions(range, CodeActionKind.QuickFix, textDocument(uri, languageId, quoted))).toEqual([]);
    }
  }

  enabled = false;
  try {
    const { uri, languageId, text } = floatDocuments[0];
    const document = textDocument(uri, languageId, text);
    openDocument!(document);
    expect(published.has(uri)).toBe(false);
    expect(codeActionsProvider!.provideCodeActions(document, wholeDocument(text), { diagnostics: [] })).toEqual([]);
  } finally {
    enabled = true;
  }
});

test.each([true, false])("VS Code associates each YAML fix with its published diagnostic and edits its full span, strict = %s", async (setting) => {
  strict = setting;
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);
  for (const [i, { page, edits }] of yamlPages.entries()) {
    const uri = `file:///convert-${i}-${setting}.md`;
    const document = textDocument(uri, "markdown", page);
    openDocument!(document);
    const diagnostics = published.get(uri) as { code: string; range: Range }[];
    const result = codeActionsProvider!.provideCodeActions(document, wholeDocument(page), { diagnostics });
    // Strict mode stops at its first error.
    expect(result).toEqual((setting ? edits.slice(0, 1) : edits).map(e => {
      const diagnostic = diagnostics.find(d => d.code === e.code &&
        d.range.startLine === e.line && d.range.startCharacter === e.character);
      expect(diagnostic?.range).toEqual(new Range(e.line, e.character, e.line, e.diagnosticEnd));
      return { title: e.title, kind: CodeActionKind.QuickFix, isPreferred: true, diagnostics: [diagnostic],
        edit: { replacements: e.edits.map(({ range: { start, end }, newText }) =>
          ({ uri, range: new Range(start.line, start.character, end.line, end.character), newText })) } };
    }));
  }
  // The documents that the fixer is held to: what the editor receives for each action, made in a copy of the page.
  for (const [i, { page, ...expected }] of acceptancePages.entries()) {
    const uri = `file:///held-${i}-${setting}.md`;
    const document = textDocument(uri, "markdown", page);
    openDocument!(document);
    const result = codeActionsProvider!.provideCodeActions(document, wholeDocument(page), { diagnostics: published.get(uri) }) as
      { title: string; edit: WorkspaceEdit }[];
    const received = result.map(({ title, edit }) => ({ title, edits: edit.replacements }));
    expect(offered(page, received)).toEqual(setting ? expected.strict : expected.nonStrict);
  }
});

test("semantic tokens mark keys, comments and dollar escapes in front matter at the document's lines", async () => {
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  // line, character, length, type (0 property, 1 comment, 2 operator)
  expect(
    semanticTokensProvider?.provideDocumentSemanticTokens(
      textDocument("file:///tokens.lima", "lima", "author: # who\n  name: Alice\n"),
    ),
  ).toEqual([
    [0, 0, 6, 0],
    [0, 8, 5, 1],
    [1, 2, 4, 0],
  ]);
  expect(
    semanticTokensProvider?.provideDocumentSemanticTokens(
      textDocument("file:///post.mdx", "mdx", "---\ntitle: $$ # hi\n---\n# Post\n"),
    ),
  ).toEqual([
    [1, 0, 5, 0],
    [1, 7, 2, 2],
    [1, 10, 4, 1],
  ]);
});

