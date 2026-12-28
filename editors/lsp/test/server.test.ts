import { expect, test } from "bun:test";
import { Duplex } from "node:stream";
import {
  CodeActionRequest,
  DidChangeConfigurationNotification,
  DidChangeTextDocumentNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DefinitionRequest,
  DiagnosticSeverity,
  HoverRequest,
  InitializeRequest,
  InitializedNotification,
  PublishDiagnosticsNotification,
  SemanticTokensRequest,
  ShutdownRequest,
  type PublishDiagnosticsParams,
  createProtocolConnection,
} from "vscode-languageserver/node.js";
import {
  assertQuotedFloats,
  cliFloatWarnings,
  floatDocuments,
  FLOAT_SPELLING_CODE,
  wholeDocument,
} from "../../shared/test-fixtures/float-spelling.js";
import { acceptancePages, offered, yamlPages } from "../../shared/test-fixtures/yaml-fixes.js";
import { frontMatterPage, readerCases, referenceAfterRecovery } from "../../shared/test-fixtures/readers.js";
import { createLimaLanguageServer } from "../src/server.js";

function duplexPair(): [Duplex, Duplex] {
  let left!: Duplex;
  let right!: Duplex;
  left = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      right.push(chunk);
      callback();
    },
  });
  right = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      left.push(chunk);
      callback();
    },
  });
  return [left, right];
}

test("diagnostics and references survive the LSP round trip", async () => {
  const [clientStream, serverStream] = duplexPair();
  const server = createLimaLanguageServer(serverStream, serverStream, { debounceMs: 0 });
  const client = createProtocolConnection(clientStream, clientStream);
  const pending: Array<(params: PublishDiagnosticsParams) => void> = [];
  let notificationCount = 0;
  client.onNotification(PublishDiagnosticsNotification.type, (params) => {
    notificationCount += 1;
    pending.shift()?.(params);
  });
  client.listen();

  const nextDiagnostics = () =>
    new Promise<PublishDiagnosticsParams>((resolve) => pending.push(resolve));
  const uri = "file:///broken.lima";

  try {
    const initializeResult = await client.sendRequest(InitializeRequest.type, {
      processId: null,
      rootUri: null,
      capabilities: {},
      initializationOptions: {
        lima: { diagnostics: { strict: false } },
      },
    });
    expect(initializeResult.capabilities).toMatchObject({
      hoverProvider: true,
      definitionProvider: true,
      semanticTokensProvider: {
        legend: { tokenTypes: ["property", "comment", "operator", "variable"], tokenModifiers: [] },
        full: true,
      },
    });
    await client.sendNotification(InitializedNotification.type, {});

    const opened = nextDiagnostics();
    await client.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: {
        uri,
        languageId: "lima",
        version: 1,
        text: "tags: [1, [2]]\n",
      },
    });
    expect(await opened).toMatchObject({
      uri,
      diagnostics: [
        {
          code: "INVALID_FLOW_SYNTAX",
          severity: 1,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 14 },
          },
        },
      ],
    });

    const changed = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: "a: 1\na: 2\n" }],
    });
    expect(await changed).toMatchObject({
      uri,
      diagnostics: [
        {
          code: "DUPLICATE_KEY",
          severity: 2,
          range: {
            start: { line: 1, character: 0 },
            end: { line: 1, character: 4 },
          },
        },
      ],
    });

    const countBeforeIrrelevantConfig = notificationCount;
    await client.sendNotification(DidChangeConfigurationNotification.type, {
      settings: {},
    });
    // A request on the same connection is processed after the notification.
    await client.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 0, character: 0 } });
    expect(notificationCount).toBe(countBeforeIrrelevantConfig);

    const changedAfterConfig = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 3 },
      contentChanges: [{ text: "a: 1\na: 3\n" }],
    });
    expect(await changedAfterConfig).toMatchObject({
      uri,
      diagnostics: [{ code: "DUPLICATE_KEY", severity: 2 }],
    });

    const referencesChanged = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 4 },
      contentChanges: [
        {
          text:
            "title: Hello\n" +
            "summary: ${title}\n" +
            "missing: ${nonexistent}\n",
        },
      ],
    });
    expect(await referencesChanged).toEqual({ uri, diagnostics: [] });

    const hover = await client.sendRequest(HoverRequest.type, {
      textDocument: { uri },
      position: { line: 1, character: 12 },
    });
    expect(hover).toMatchObject({
      contents: {
        kind: "markdown",
        value: expect.stringContaining("defined on line 1"),
      },
      range: {
        start: { line: 1, character: 9 },
        end: { line: 1, character: 17 },
      },
    });

    expect(
      await client.sendRequest(DefinitionRequest.type, {
        textDocument: { uri },
        position: { line: 1, character: 12 },
      }),
    ).toEqual({
      uri,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
    });

    const unresolvedHover = await client.sendRequest(HoverRequest.type, {
      textDocument: { uri },
      position: { line: 2, character: 12 },
    });
    expect(unresolvedHover?.contents).toMatchObject({
      value: expect.stringContaining("No matching resolvable document path"),
    });
    expect(
      await client.sendRequest(DefinitionRequest.type, {
        textDocument: { uri },
        position: { line: 2, character: 12 },
      }),
    ).toBeNull();

    const partialChanged = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 5 },
      contentChanges: [{ text: "author: $(people/alice.name)\nshell: $${HOME}\n" }],
    });
    expect(await partialChanged).toEqual({ uri, diagnostics: [] });

    const partialHover = await client.sendRequest(HoverRequest.type, {
      textDocument: { uri },
      position: { line: 0, character: 14 },
    });
    expect(partialHover?.contents).toMatchObject({
      value: expect.stringContaining("supplied by the caller"),
    });
    expect(
      await client.sendRequest(DefinitionRequest.type, {
        textDocument: { uri },
        position: { line: 0, character: 14 },
      }),
    ).toBeNull();

    const escapeHover = await client.sendRequest(HoverRequest.type, {
      textDocument: { uri },
      position: { line: 1, character: 8 },
    });
    expect(escapeHover).toMatchObject({
      contents: { value: expect.stringContaining("literal dollar") },
      range: { start: { line: 1, character: 7 }, end: { line: 1, character: 9 } },
    });
    const escapeTokens = await client.sendRequest(SemanticTokensRequest.type, { textDocument: { uri } });
    expect(escapeTokens?.data).toEqual([0, 0, 6, 0, 0, 0, 8, 20, 3, 0, 1, 0, 5, 0, 0, 0, 7, 2, 2, 0]);

    const strictConfigRefresh = nextDiagnostics();
    await client.sendNotification(DidChangeConfigurationNotification.type, {
      settings: { lima: { diagnostics: { strict: true } } },
    });
    expect(await strictConfigRefresh).toEqual({ uri, diagnostics: [] });

    const strictDocumentChanged = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 6 },
      contentChanges: [
        { text: "title: first\ntitle: second\nref: ${title}\n" },
      ],
    });
    expect(await strictDocumentChanged).toMatchObject({
      uri,
      diagnostics: [{ code: "DUPLICATE_KEY", severity: 1 }],
    });

    const strictHover = await client.sendRequest(HoverRequest.type, {
      textDocument: { uri },
      position: { line: 2, character: 8 },
    });
    expect(strictHover?.contents).toMatchObject({
      value: expect.stringContaining("configured strict mode"),
    });
    expect(
      await client.sendRequest(DefinitionRequest.type, {
        textDocument: { uri },
        position: { line: 2, character: 8 },
      }),
    ).toBeNull();

    const unrecognisedChanged = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 7 },
      contentChanges: [{ text: "title: ok\nmissing separator\n" }],
    });
    expect(await unrecognisedChanged).toMatchObject({
      uri,
      diagnostics: [
        {
          code: "UNRECOGNIZED_LINE",
          message: 'Lima: unrecognised line: "missing separator" at line 2',
        },
      ],
    });

    const unsupportedYamlChanged = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 8 },
      contentChanges: [
        { text: "link: https://example.org/x#top\nbody: >\n  folded\n" },
      ],
    });
    expect(await unsupportedYamlChanged).toMatchObject({
      uri,
      diagnostics: [
        {
          code: "UNSUPPORTED_YAML",
          severity: 1,
          message: expect.stringContaining("| or |- for multiline text and ^^"),
          range: { start: { line: 1, character: 6 } },
        },
      ],
    });

    const invalidDocumentChanged = nextDiagnostics();
    await client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version: 9 },
      contentChanges: [{ text: "title: \ud800\n" }],
    });
    expect(await invalidDocumentChanged).toMatchObject({
      uri,
      diagnostics: [{ code: "INVALID_DOCUMENT", severity: 1 }],
    });

    const closed = nextDiagnostics();
    await client.sendNotification(DidCloseTextDocumentNotification.type, {
      textDocument: { uri },
    });
    expect(await closed).toEqual({ uri, diagnostics: [] });

    await client.sendRequest(ShutdownRequest.type);
  } finally {
    client.dispose();
    server.dispose();
  }
});

test("LSP hover and definition follow the reader, including YAML skill front matter", async () => {
  const [clientStream, serverStream] = duplexPair();
  const server = createLimaLanguageServer(serverStream, serverStream, { debounceMs: 0 });
  const client = createProtocolConnection(clientStream, clientStream);
  const pending: Array<(params: PublishDiagnosticsParams) => void> = [];
  client.onNotification(PublishDiagnosticsNotification.type, (params) => pending.shift()?.(params));
  client.listen();

  const open = async (uri: string, languageId: string, text: string) => {
    const report = new Promise<PublishDiagnosticsParams>((resolve) => pending.push(resolve));
    await client.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri, languageId, text, version: 1 },
    });
    return report;
  };
  const navigate = async (uri: string, line: number) => {
    const at = { textDocument: { uri }, position: { line, character: 7 } };
    return {
      hover: await client.sendRequest(HoverRequest.type, at),
      definition: await client.sendRequest(DefinitionRequest.type, at),
    };
  };
  const page = frontMatterPage(referenceAfterRecovery);
  const expectYamlTarget = async (uri: string) => {
    const { hover, definition } = await navigate(uri, 6);
    expect(hover?.contents).toMatchObject({ value: expect.stringContaining("Target `title` (string), defined on line 2.") });
    const point = { line: 1, character: 0 };
    expect(definition).toEqual({ uri, range: { start: point, end: point } });
  };
  const expectStrictError = async (uri: string, line: number) => {
    const { hover, definition } = await navigate(uri, line);
    expect(hover?.contents).toMatchObject({ value: expect.stringContaining("configured strict mode") });
    expect(definition).toBeNull();
  };

  try {
    await client.sendRequest(InitializeRequest.type, { processId: null, rootUri: null, capabilities: {} });
    await client.sendNotification(InitializedNotification.type, {});
    const post = "file:///dir/page.md";
    const { diagnostics } = await open(post, "markdown", page);
    expect(diagnostics.map(({ code, severity }) => [code, severity])).toEqual([
      ["UNSUPPORTED_YAML", DiagnosticSeverity.Warning], ["UNSUPPORTED_YAML", DiagnosticSeverity.Warning],
    ]);
    await expectYamlTarget(post);
    const standalone = "file:///dir/page.lima";
    await open(standalone, "lima", referenceAfterRecovery);
    await expectStrictError(standalone, 5);

    await client.sendNotification(DidChangeConfigurationNotification.type, {
      settings: { lima: { diagnostics: { reader: "lima" } } },
    });
    await expectStrictError(post, 6);
    const skill = "file://srv.2024/share/SKILL.md";
    await open(skill, "markdown", page);
    await expectYamlTarget(skill);
    await client.sendRequest(ShutdownRequest.type);
  } finally {
    client.dispose();
    server.dispose();
  }
});

test("semantic tokens mark keys, comments and quoted references as outline() reads them", async () => {
  const [clientStream, serverStream] = duplexPair();
  const server = createLimaLanguageServer(serverStream, serverStream, { debounceMs: 0 });
  const client = createProtocolConnection(clientStream, clientStream);
  const opened = new Map<string, () => void>();
  client.onNotification(PublishDiagnosticsNotification.type, ({ uri }) =>
    opened.get(uri)?.(),
  );
  client.listen();
  const open = (uri: string, languageId: string, text: string) => {
    const published = new Promise<void>((resolve) => opened.set(uri, resolve));
    void client.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri, languageId, version: 1, text },
    });
    return published;
  };
  const tokens = async (uri: string) =>
    (await client.sendRequest(SemanticTokensRequest.type, { textDocument: { uri } }))?.data;

  try {
    await client.sendRequest(InitializeRequest.type, {
      processId: null,
      rootUri: null,
      capabilities: {},
    });
    await client.sendNotification(InitializedNotification.type, {});

    await open(
      "file:///tokens.lima",
      "lima",
      "author: # who\n  name: Alice\nlink: https://example.org/x#top\nbyline: \"see ${author.name}\"\n",
    );
    // line delta, start delta, length, type (0 property, 1 comment, 3 variable), modifiers
    expect(await tokens("file:///tokens.lima")).toEqual([
      0, 0, 6, 0, 0,
      0, 8, 5, 1, 0,
      1, 2, 4, 0, 0,
      1, 0, 4, 0, 0,
      1, 0, 6, 0, 0,
      0, 13, 14, 3, 0,
    ]);

    await open("file:///post.md", "markdown", "---\ntitle: Hello # hi\n---\n# Post\n");
    expect(await tokens("file:///post.md")).toEqual([
      1, 0, 5, 0, 0,
      0, 13, 4, 1, 0,
    ]);

    const mdx = { uri: "file:///post.mdx" };
    await open(mdx.uri, "mdx", "---\r\n𐐀: title\r\nr: 😀 ${𐐀}\r\n---\r\n${𐐀}");
    const at = { textDocument: mdx, position: { line: 2, character: 9 } };
    expect(await client.sendRequest(HoverRequest.type, at)).toMatchObject({
      range: { start: { line: 2, character: 6 }, end: { line: 2, character: 11 } },
      contents: { value: expect.stringContaining("defined on line 2") },
    });
    expect(await client.sendRequest(DefinitionRequest.type, at)).toEqual({
      uri: mdx.uri, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } },
    });
    expect(await client.sendRequest(HoverRequest.type, { ...at, position: { line: 4, character: 2 } })).toBeNull();

    expect(await tokens("file:///unopened.lima")).toEqual([]);

    await client.sendRequest(ShutdownRequest.type);
  } finally {
    client.dispose();
    server.dispose();
  }
});

test("findings on one line keep their order and ranges, empty front matter has none, and unclosed front matter one", async () => {
  const [clientStream, serverStream] = duplexPair();
  const server = createLimaLanguageServer(serverStream, serverStream, { debounceMs: 0 });
  const client = createProtocolConnection(clientStream, clientStream);
  const published = new Map<string, (params: PublishDiagnosticsParams) => void>();
  client.onNotification(PublishDiagnosticsNotification.type, (params) =>
    published.get(params.uri)?.(params),
  );
  client.listen();
  const diagnosticsOf = (uri: string, languageId: string, text: string) => {
    const diagnostics = new Promise<PublishDiagnosticsParams>((resolve) => published.set(uri, resolve));
    void client.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri, languageId, version: 1, text },
    });
    return diagnostics;
  };

  try {
    await client.sendRequest(InitializeRequest.type, {
      processId: null,
      rootUri: null,
      capabilities: {},
      initializationOptions: {
        lima: { diagnostics: { strict: false, ignoreUnresolvedReferences: false } },
      },
    });
    await client.sendNotification(InitializedNotification.type, {});

    // Two tokens behind astral characters on line 2 of the front matter, which is line 2 of the document.
    const post = await diagnosticsOf(
      "file:///post.md",
      "markdown",
      "---\nok: 1\ns: 😀 ${a} 𐐀 $(b) ${c\n---\n",
    );
    expect(post.diagnostics.map(({ code, range }) => [code, range.start, range.end])).toEqual([
      ["INVALID_REFERENCE_SYNTAX", { line: 2, character: 19 }, { line: 2, character: 21 }],
      ["UNRESOLVED_REFERENCE", { line: 2, character: 6 }, { line: 2, character: 10 }],
      ["UNRESOLVED_REFERENCE", { line: 2, character: 14 }, { line: 2, character: 18 }],
    ]);

    // The second fence closes the block, so the rule below the text is Markdown's.
    const empty = await diagnosticsOf("file:///empty.md", "markdown", "---\n---\nBody text\n---\n");
    expect(empty.diagnostics).toEqual([]);

    // A byte order mark before the opening fence leaves the front matter to Lima.
    const marked = await diagnosticsOf("file:///marked.md", "markdown", "\uFEFF---\nwhen: 2024-13-99\n---\n");
    expect(marked.diagnostics.map(({ code, range }) => [code, range.start.line])).toEqual([["INVALID_DATE", 1]]);

    // Front matter that never closes is no Lima text: its one finding covers the hyphens of the opening fence.
    const unclosed = await diagnosticsOf("file:///unclosed.md", "markdown", "\uFEFF---\nwhen: 2024-13-99\n");
    expect(unclosed.diagnostics.map(({ code, severity, range }) => [code, severity, range.start, range.end])).toEqual([
      ["frontmatter/unclosed", 1, { line: 0, character: 1 }, { line: 0, character: 4 }],
    ]);

    await client.sendRequest(ShutdownRequest.type);
  } finally {
    client.dispose();
    server.dispose();
  }
});

test.each([true, false])("diagnostics and quick fixes over LSP with strict = %s", async (strict) => {
  const [clientStream, serverStream] = duplexPair();
  const server = createLimaLanguageServer(serverStream, serverStream, { debounceMs: 0 });
  const client = createProtocolConnection(clientStream, clientStream);
  const pending: Array<(params: PublishDiagnosticsParams) => void> = [];
  client.onNotification(PublishDiagnosticsNotification.type, (params) => pending.shift()?.(params));
  client.listen();
  const nextDiagnostics = () =>
    new Promise<PublishDiagnosticsParams>((resolve) => pending.push(resolve));

  try {
    const initialized = await client.sendRequest(InitializeRequest.type, {
      processId: null,
      rootUri: null,
      capabilities: {
        textDocument: { codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix"] } } } },
      },
      initializationOptions: { lima: { diagnostics: { strict, reader: "lima" } } },
    });
    expect(initialized.capabilities.codeActionProvider).toEqual({ codeActionKinds: ["quickfix"] });
    await client.sendNotification(InitializedNotification.type, {});

    for (const document of floatDocuments) {
      const { uri, languageId, text, coreCode } = document;
      const opened = nextDiagnostics();
      await client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId, text, version: 1 },
      });
      const { diagnostics } = await opened;
      const expected = cliFloatWarnings(document).map(({ range, code, message, spelling }) => ({
        diagnostic: { range, code, message, source: "lima", severity: DiagnosticSeverity.Warning },
        edit: { range, newText: `"${spelling}"` },
      }));
      expect(diagnostics.filter(({ code }) => code === FLOAT_SPELLING_CODE)).toEqual(
        expected.map(({ diagnostic }) => diagnostic),
      );
      if (coreCode) {
        expect(diagnostics.find(({ code }) => code === coreCode)?.severity).toBe(
          coreCode === "DUPLICATE_KEY" && !strict ? 2 : 1,
        );
      }

      const range = wholeDocument(text);
      const actions = (at = range, only = ["quickfix"]) => client.sendRequest(CodeActionRequest.type, {
        textDocument: { uri }, range: at, context: { diagnostics, only },
      });
      const result = await actions();
      expect(result).toEqual(expected.map(({ diagnostic, edit }) => ({
        title: "Quote the value", kind: "quickfix", isPreferred: true, diagnostics: [diagnostic],
        edit: { changes: { [uri]: [edit] } },
      })));
      const edits = result!.flatMap((action) => "edit" in action ? action.edit!.changes![uri] : []);
      const quoted = assertQuotedFloats(document, edits);

      if (expected.length > 0) {
        const { start, end } = expected[0].diagnostic.range;
        expect(await actions({ start, end: start })).toEqual(result!.slice(0, 1));
        expect(await actions({ start: end, end })).toEqual([]);
        expect(await actions(range, ["refactor"])).toEqual([]);

        const changed = nextDiagnostics();
        await client.sendNotification(DidChangeTextDocumentNotification.type, {
          textDocument: { uri, version: 2 }, contentChanges: [{ text: quoted }],
        });
        await changed;
        expect(await actions()).toEqual([]); // The client still sent the old diagnostics.
      }
    }

    for (const [i, { page, edits }] of yamlPages.entries()) {
      const uri = `file:///convert-${i}.mdx`;
      const opened = nextDiagnostics();
      await client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: "mdx", text: page, version: 1 },
      });
      const { diagnostics } = await opened;
      const actions = (range = wholeDocument(page)) => client.sendRequest(CodeActionRequest.type, {
        textDocument: { uri }, range, context: { diagnostics },
      });
      const expected = (strict ? edits.slice(0, 1) : edits).map(({ code, title, line, character, diagnosticEnd, edits }) => {
        const diagnostic = diagnostics.find(d => d.code === code &&
          d.range.start.line === line && d.range.start.character === character);
        expect(diagnostic?.range.end).toEqual({ line, character: diagnosticEnd });
        return { title, kind: "quickfix", isPreferred: true, diagnostics: [diagnostic!], edit: { changes: { [uri]: edits } } };
      });
      expect(await actions()).toEqual(expected);
      // A request at one diagnostic has its action, and that of another diagnostic with the same range: a pair and its key.
      for (const { diagnostics: [{ range }] } of expected) {
        expect(await actions(range)).toEqual(expected.filter(action => Bun.deepEquals(action.diagnostics[0].range, range)));
      }
      const changed = nextDiagnostics();
      await client.sendNotification(DidChangeTextDocumentNotification.type, {
        textDocument: { uri, version: 2 }, contentChanges: [{ text: "---\r\nsummary: ok\r\n---" }],
      });
      await changed;
      expect(await actions()).toEqual([]);
    }

    // The documents that the fixer is held to: what the client receives for each action, made in a copy of the page.
    for (const [i, { page, ...expected }] of acceptancePages.entries()) {
      const uri = `file:///held-${i}.md`;
      const opened = nextDiagnostics();
      await client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: "markdown", text: page, version: 1 },
      });
      const { diagnostics } = await opened;
      const result = await client.sendRequest(CodeActionRequest.type, {
        textDocument: { uri }, range: wholeDocument(page), context: { diagnostics },
      });
      const received = result!.map(action => ({ title: action.title, edits: "edit" in action ? action.edit!.changes![uri] : [] }));
      expect(offered(page, received)).toEqual(strict ? expected.strict : expected.nonStrict);
    }

    await client.sendRequest(ShutdownRequest.type);
  } finally {
    client.dispose();
    server.dispose();
  }
});

test("the LSP publishes YAML by default and refreshes diagnostics and actions when the reader changes", async () => {
  const [clientStream, serverStream] = duplexPair();
  const server = createLimaLanguageServer(serverStream, serverStream, { debounceMs: 0 });
  const client = createProtocolConnection(clientStream, clientStream);
  const published = new Map<string, PublishDiagnosticsParams["diagnostics"]>();
  const pending: (() => void)[] = [];
  client.onNotification(PublishDiagnosticsNotification.type, ({ uri, diagnostics }) => {
    published.set(uri, diagnostics);
    pending.shift()?.();
  });
  client.listen();

  const documents = readerCases.flatMap((fixture, index) => {
    const page = frontMatterPage(fixture.text);
    return [
      { uri: `file:///reader-${index}.mdx`, languageId: "mdx", text: page, fixture },
      { uri: `file:///reader-${index}.lima`, languageId: "lima", text: fixture.text, fixture },
      { uri: `file:///reader-${index}/%53kIlL.md`, languageId: "markdown", text: page, fixture },
    ];
  });
  try {
    await client.sendRequest(InitializeRequest.type, {
      processId: null,
      rootUri: null,
      capabilities: {},
    });
    await client.sendNotification(InitializedNotification.type, {});
    for (const { uri, languageId, text } of documents) {
      const opened = new Promise<void>(resolve => pending.push(resolve));
      await client.sendNotification(DidOpenTextDocumentNotification.type, { textDocument: { uri, languageId, text, version: 1 } });
      await opened;
    }
    for (const { reader, strict, change } of [
      { reader: "yaml", strict: true },
      { reader: "lima", strict: true, change: { reader: "lima" } },
      { reader: "lima", strict: false, change: { strict: false } },
      { reader: "lima", strict: false, change: { reader: "unknown", strict: "unknown" } },
      { reader: "lima", strict: false, change: {} },
    ]) {
      if (change) {
        await client.sendNotification(DidChangeConfigurationNotification.type, { settings: { lima: { diagnostics: change } } });
      }
      for (const { uri, languageId, text, fixture: { code, yaml, lima, fix, yamlSyntax } } of documents) {
        const effective = languageId === "lima" ? "lima" : languageId === "markdown" ? "yaml" : reader;
        const actions = await client.sendRequest(CodeActionRequest.type, {
          textDocument: { uri }, range: wholeDocument(text), context: { diagnostics: [] },
        });
        const message = effective === "yaml" ? yaml : lima;
        const severity = effective === "lima" && strict ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning;
        const diagnostics = published.get(uri);
        expect(diagnostics?.map(({ code, message, severity }) => ({ code, message, severity }))).toEqual(
          [
            ...(message ? [{ code, message: expect.stringContaining(message), severity }] : []),
            ...(effective === "yaml" && yamlSyntax ? [{ code: "yaml/syntax", message: yamlSyntax, severity: DiagnosticSeverity.Error }] : []),
          ],
        );
        for (const action of actions!) expect(action).toMatchObject({ diagnostics });
        const received = actions!.map(action => ({ title: action.title, edits: "edit" in action ? action.edit!.changes![uri] : [] }));
        expect(offered(text, received)).toEqual(effective === "lima" && fix ?
          [[fix.title, languageId === "lima" ? fix.text : frontMatterPage(fix.text)]] : []);
      }
    }
    await client.sendRequest(ShutdownRequest.type);
  } finally {
    client.dispose();
    server.dispose();
  }
});
