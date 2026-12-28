import { afterEach, expect, mock, test } from "bun:test";
import { DEFAULT_FRONT_MATTER_READER, FRONT_MATTER_READERS } from "../../../js/tooling/yaml-fixes.ts";
import manifest from "../package.json";
import type { RangeLike } from "../../shared/finding-range.js";
import {
  assertQuotedFloats,
  cliFloatWarnings,
  floatDocuments,
  FLOAT_SPELLING_CODE,
  wholeDocument,
} from "../../shared/test-fixtures/float-spelling.js";
import { acceptancePages, offered, yamlPages } from "../../shared/test-fixtures/yaml-fixes.js";
import { foldedWithLaterRecovery, frontMatterPage, readerCases, referenceAfterRecovery } from "../../shared/test-fixtures/readers.js";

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
let strict: unknown;
let enabled = true;
let reader: unknown;
let ignoreUnresolvedReferences: unknown;
let openDocument: ((document: unknown) => void) | undefined;
let changeConfiguration: ((event: { affectsConfiguration(section: string): boolean }) => void) | undefined;
const openDocuments: unknown[] = [];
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
    textDocuments: openDocuments,
    onDidChangeTextDocument: () => disposable,
    onDidOpenTextDocument: (listener: (document: unknown) => void) => {
      openDocument = listener;
      return disposable;
    },
    onDidCloseTextDocument: () => disposable,
    onDidChangeConfiguration: (listener: typeof changeConfiguration) => {
      changeConfiguration = listener;
      return disposable;
    },
    getConfiguration: () => ({
      get: (setting: string, fallback: unknown) => {
        if (setting === "diagnostics.strict") return strict ?? fallback;
        if (setting === "diagnostics.enable") return enabled;
        if (setting === "diagnostics.reader") return reader ?? fallback;
        if (setting === "diagnostics.ignoreUnresolvedReferences") return ignoreUnresolvedReferences ?? fallback;
        return fallback;
      },
    }),
  },
}));

afterEach(() => {
  reader = undefined;
  strict = undefined;
  ignoreUnresolvedReferences = undefined;
  openDocuments.length = 0;
});

test("the VS Code reader setting declares the checker's choices and default", () => {
  expect(manifest.contributes.configuration.properties["lima.diagnostics.reader"]).toMatchObject({
    type: "string",
    enum: [...FRONT_MATTER_READERS],
    default: DEFAULT_FRONT_MATTER_READER,
  });
});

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

test("VS Code hover and definition follow the reader, including YAML skill front matter", async () => {
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  const page = frontMatterPage(referenceAfterRecovery);
  const post = textDocument("file:///dir/page.md", "markdown", page);
  const standalone = textDocument("file:///dir/page.lima", "lima", referenceAfterRecovery);
  const skill = textDocument("myfs://workspace:main/SKILL.md", "markdown", page);
  const position = { line: 6, character: 7 };
  const expectYamlTarget = (document: typeof post) => {
    expect(hoverProvider!.provideHover(document, position)).toMatchObject({
      contents: { value: expect.stringContaining("Target `title` (string), defined on line 2.") },
    });
    expect(definitionProvider!.provideDefinition(document, position)).toEqual({
      uri: document.uri,
      range: new Range(1, 0, 1, 0),
    });
  };
  const expectStrictError = (document: typeof post, at: typeof position) => {
    expect(hoverProvider!.provideHover(document, at)).toMatchObject({
      contents: { value: expect.stringContaining("configured strict mode") },
    });
    expect(definitionProvider!.provideDefinition(document, at)).toBeNull();
  };

  expectYamlTarget(post);
  expectStrictError(standalone, { line: 5, character: 7 });

  reader = "lima";
  expectStrictError(post, position);
  expectYamlTarget(skill);
});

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
        coreCode === "DUPLICATE_KEY" ? 1 : 0,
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
  reader = "lima";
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

test("VS Code uses the configured reader for diagnostics and actions, with YAML as the default", async () => {
  strict = false;
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  for (const setting of [undefined, "lima"] as const) {
    reader = setting;
    for (const [index, fixture] of readerCases.entries()) {
      const { text, code, yaml, lima, fix, yamlSyntax } = fixture;
      const documents = [
        { uri: `file:///reader-${index}.md`, language: "markdown", source: frontMatterPage(text), effective: setting ?? "yaml" },
        { uri: `file:///reader-${index}.lima`, language: "lima", source: text, effective: "lima" },
        { uri: `file:///reader-${index}/sKiLl.md`, language: "markdown", source: frontMatterPage(text), effective: "yaml" },
      ];
      for (const { uri, language, source, effective } of documents) {
        const document = textDocument(uri, language, source);
        openDocument!(document);
        const diagnostics = published.get(uri) as { code: string; message: string; severity: number }[];
        const message = effective === "yaml" ? yaml : lima;
        expect(diagnostics.map(({ code, message, severity }) => ({ code, message, severity }))).toEqual(
          [
            ...(message ? [{ code, message: expect.stringContaining(message), severity: 1 }] : []),
            ...(effective === "yaml" && yamlSyntax ? [{ code: "yaml/syntax", message: yamlSyntax, severity: 0 }] : []),
          ],
        );
        const actions = codeActionsProvider!.provideCodeActions(document, wholeDocument(source), { diagnostics }) as
          { title: string; edit: WorkspaceEdit }[];
        const received = actions.map(({ title, edit }) => ({ title, edits: edit.replacements }));
        expect(offered(source, received)).toEqual(effective === "lima" && fix ?
          [[fix.title, language === "lima" ? fix.text : frontMatterPage(fix.text)]] : []);
      }
    }
  }
});

test("VS Code refreshes when the reader changes and uses defaults for missing or unknown settings", async () => {
  const page = frontMatterPage(foldedWithLaterRecovery);
  const documents = ["file://server.1/share/notes.md", "file:///dir/other.md"]
    .map(uri => textDocument(uri, "markdown", page));
  openDocuments.push(...documents);
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  const assertCheck = (effective: "yaml" | "lima") => {
    for (const document of documents) {
      const diagnostics = published.get(document.uri.toString()) as { severity: number }[];
      expect(diagnostics.map(({ severity }) => severity)).toEqual(effective === "yaml" ? [1, 1] : [0]);
      const actions = codeActionsProvider!.provideCodeActions(document, wholeDocument(page), { diagnostics });
      expect(actions).toMatchObject([effective === "yaml"
        ? { title: "Use Lima's spelling", diagnostics: [diagnostics[1]] }
        : { title: "Use a literal block scalar", diagnostics: [diagnostics[0]] }]);
    }
  };
  const changeReader = (value: unknown) => {
    reader = value;
    const changed = "lima.diagnostics.reader";
    changeConfiguration!({ affectsConfiguration: (section) => section === changed || changed.startsWith(section + ".") });
  };

  assertCheck("yaml");
  for (const value of ["unknown", undefined]) {
    changeReader("lima");
    assertCheck("lima");
    changeReader(value);
    assertCheck("yaml");
  }
});

test.each(["unknown", 0, undefined])("VS Code uses the strict default with %s as the strict setting", async (value) => {
  strict = value;
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  const uri = "file:///strict-default.lima";
  const document = textDocument(uri, "lima", referenceAfterRecovery);
  openDocument!(document);
  expect(published.get(uri)).toMatchObject([{ code: "UNSUPPORTED_YAML", severity: 0 }]);
  const position = { line: 5, character: 7 };
  expect(hoverProvider!.provideHover(document, position)).toMatchObject({
    contents: { value: expect.stringContaining("configured strict mode") },
  });
  expect(definitionProvider!.provideDefinition(document, position)).toBeNull();
});

test.each([
  [undefined, true],
  [0, true],
  [false, false],
] as const)("VS Code with ignoreUnresolvedReferences set to %s suppresses unresolved references: %s", async (value, ignored) => {
  ignoreUnresolvedReferences = value;
  const { activate } = await import("../src/extension.js");
  activate({ subscriptions: [] } as never);

  const uri = "file:///unresolved.lima";
  openDocument!(textDocument(uri, "lima", "ref: ${missing}\n"));
  const diagnostics = published.get(uri) as { code: string }[];
  expect(diagnostics.map(({ code }) => code)).toEqual(ignored ? [] : ["UNRESOLVED_REFERENCE"]);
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

