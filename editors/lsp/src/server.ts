import { readFileSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  CodeActionKind,
  createConnection,
  DiagnosticSeverity,
  type Diagnostic,
  type InitializeResult,
  MarkupKind,
  SemanticTokensBuilder,
  TextDocumentSyncKind,
  TextEdit,
} from "vscode-languageserver/node.js";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { FRONT_MATTER_READERS } from "../../../js/tooling/yaml-fixes.ts";
import { DEBOUNCE_MS } from "../../shared/constants.js";
import { check, type LimaFinding } from "../../shared/diagnostics.js";
import { DEFAULT_DIAGNOSTIC_SETTINGS, limaDocumentText, type DiagnosticSettings } from "../../shared/document-text.js";
import { findingRanges, type RangeLike } from "../../shared/finding-range.js";
import { quickFixes } from "../../shared/quick-fixes.js";
import { ReferenceResolver } from "../../shared/references.js";
import {
  SEMANTIC_TOKEN_TYPES,
  SemanticTokenCache,
} from "../../shared/semantic-tokens.js";
import { DocumentStore } from "./document-store.js";

/**
 * The published package's own version, read from package.json at startup
 * instead of duplicated as a literal — a stale hardcoded string is exactly
 * the drift this reads around (dist/server.js ships next to package.json
 * in the npm tarball, see the "files" field).
 */
const SERVER_VERSION: string = (() => {
  const packageJsonUrl = new URL("../package.json", import.meta.url);
  const contents = readFileSync(fileURLToPath(packageJsonUrl), "utf8");
  return (JSON.parse(contents) as { version: string }).version;
})();

export interface ServerOptions {
  /** The production default is 300 ms; tests may shorten it. */
  debounceMs?: number;
}

/** Create, register, and start a Lima language server on the supplied streams. */
export function createLimaLanguageServer(
  input: Readable,
  output: Writable,
  options: ServerOptions = {},
) {
  const connection = createConnection(input, output);
  let config: DiagnosticSettings = DEFAULT_DIAGNOSTIC_SETTINGS;
  const references = new ReferenceResolver();
  const semanticTokens = new SemanticTokenCache();

  const refresh = (document: TextDocument): void => {
    void connection.sendDiagnostics({
      uri: document.uri,
      diagnostics: diagnosticsOf(document, config),
    });
  };

  const documents = new DocumentStore(
    refresh,
    (uri) => {
      references.delete(uri);
      semanticTokens.delete(uri);
      void connection.sendDiagnostics({ uri, diagnostics: [] });
    },
    options.debounceMs ?? DEBOUNCE_MS,
  );

  connection.onInitialize(
    (params): InitializeResult => {
      if (params.initializationOptions !== undefined) {
        config = readConfig(params.initializationOptions);
      }
      return {
        capabilities: {
          textDocumentSync: TextDocumentSyncKind.Incremental,
          hoverProvider: true,
          definitionProvider: true,
          codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
          semanticTokensProvider: {
            legend: {
              tokenTypes: [...SEMANTIC_TOKEN_TYPES],
              tokenModifiers: [],
            },
            full: true,
          },
        },
        serverInfo: {
          name: "lima-language-server",
          version: SERVER_VERSION,
        },
      };
    },
  );

  connection.onDidChangeConfiguration(({ settings }) => {
    const next = readConfig(settings, config);
    if (
      next.strict !== config.strict ||
      next.ignoreUnresolvedReferences !== config.ignoreUnresolvedReferences ||
      next.configuredReader !== config.configuredReader
    ) {
      config = next;
      documents.refreshAll();
    }
  });

  connection.onCodeAction(({ textDocument, range, context }) => {
    const document = documents.documents.get(textDocument.uri);
    if (!document || (context.only && !context.only.includes(CodeActionKind.QuickFix))) return [];

    const fixes = quickFixes(
      readingOf(document, config), range, (line) => lspLineText(document, line), config.ignoreUnresolvedReferences,
    );
    return fixes.map(({ finding, range, title, edits }) => ({
      title,
      kind: CodeActionKind.QuickFix,
      isPreferred: true,
      diagnostics: [toDiagnostic(finding, range)],
      edit: { changes: { [document.uri]: edits.map(({ range, newText }) => TextEdit.replace(range, newText)) } },
    }));
  });

  connection.onHover(({ textDocument, position }) => {
    const document = documents.documents.get(textDocument.uri);
    if (!document) return null;
    const reference = references.referenceAt(document, position, readingOf(document, config));
    return reference
      ? {
          contents: { kind: MarkupKind.Markdown, value: reference.hover },
          range: reference.range,
        }
      : null;
  });

  connection.onDefinition(({ textDocument, position }) => {
    const document = documents.documents.get(textDocument.uri);
    if (!document) return null;
    const definition = references.referenceAt(document, position, readingOf(document, config))?.definition;
    return definition ? { uri: document.uri, range: definition } : null;
  });

  // Keys and comments as outline() reads them, over the grammar's colours.
  connection.languages.semanticTokens.on(({ textDocument }) => {
    const builder = new SemanticTokensBuilder();
    // A client asks for open documents only; the handler's type has no null.
    const document = documents.documents.get(textDocument.uri);
    if (!document) return builder.build();
    const tokens = semanticTokens.tokens(
      document.uri,
      document.version,
      () => readingOf(document, config),
    );
    for (const token of tokens) {
      builder.push(
        token.line,
        token.character,
        token.length,
        SEMANTIC_TOKEN_TYPES.indexOf(token.type),
        0,
      );
    }
    return builder.build();
  });

  const clear = (): void => {
    documents.dispose();
    references.clear();
    semanticTokens.clear();
  };
  connection.onShutdown(clear);
  connection.onExit(clear);

  documents.listen(connection);
  connection.listen();

  return {
    connection,
    documents,
    dispose(): void {
      clear();
      connection.dispose();
    },
  };
}

function diagnosticsOf(
  document: TextDocument,
  config: DiagnosticSettings,
): Diagnostic[] {
  const target = readingOf(document, config);
  if (!target) return [];
  const findings =
    target.kind === "lima" ? check(target, config.ignoreUnresolvedReferences) : [target.finding];
  const ranges = findingRanges(findings, target.lineOffset, (line) =>
    lspLineText(document, line),
  );
  return findings.map((finding, index) => toDiagnostic(finding, ranges[index]));
}

function readingOf(document: TextDocument, config: DiagnosticSettings) {
  return limaDocumentText(document.languageId, document.getText(), document.uri, config);
}

function toDiagnostic(finding: LimaFinding, range: RangeLike): Diagnostic {
  return {
    range,
    severity:
      finding.severity === "error"
        ? DiagnosticSeverity.Error
        : DiagnosticSeverity.Warning,
    source: "lima",
    code: finding.code,
    message: finding.message,
  };
}

function lspLineText(document: TextDocument, line: number): string {
  if (line < 0 || line >= document.lineCount) return "";
  const start = { line, character: 0 };
  const endOffset =
    line + 1 < document.lineCount
      ? document.offsetAt({ line: line + 1, character: 0 })
      : document.getText().length;
  const text = document.getText({
    start,
    end: document.positionAt(endOffset),
  });
  return text.replace(/[\r\n]+$/, "");
}

function readConfig(
  settings: unknown,
  base: DiagnosticSettings = DEFAULT_DIAGNOSTIC_SETTINGS,
): DiagnosticSettings {
  const diagnostics = nestedDiagnostics(settings);
  return {
    configuredReader: FRONT_MATTER_READERS.find(reader => reader === diagnostics?.reader) ?? base.configuredReader,
    strict:
      typeof diagnostics?.strict === "boolean"
        ? diagnostics.strict
        : base.strict,
    ignoreUnresolvedReferences:
      typeof diagnostics?.ignoreUnresolvedReferences === "boolean"
        ? diagnostics.ignoreUnresolvedReferences
        : base.ignoreUnresolvedReferences,
  };
}

function nestedDiagnostics(
  settings: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(settings) || !isRecord(settings.lima)) return undefined;
  const diagnostics = settings.lima.diagnostics;
  return isRecord(diagnostics) ? diagnostics : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
