import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { scanReferenceTokens2 } from "../../js/src/reference-tokens2.js";
import { fragmentToJavaScript } from "./grammar-fragments.js";

type TokenKind = "document" | "partial";

const CASES: { token: string; kind: TokenKind; valid: boolean }[] = [
  { token: "${key}", kind: "document", valid: true },
  { token: "${site.default.claim}", kind: "document", valid: true },
  { token: "${a:b-c_1.0}", kind: "document", valid: true },
  { token: "${_private.9lives}", kind: "document", valid: true },
  { token: "$(key)", kind: "partial", valid: true },
  { token: "$(people/alice.name)", kind: "partial", valid: true },
  { token: "$(a:b-c/path.more:x)", kind: "partial", valid: true },
  { token: "$(_root/name-space:part.child_2)", kind: "partial", valid: true },
  { token: "${größe}", kind: "document", valid: true },
  { token: "${autor*in}", kind: "document", valid: true },
  { token: "$(personen/zoë.name)", kind: "partial", valid: true },
  { token: "${\u0308mark}", kind: "document", valid: false },
  { token: "${*name}", kind: "document", valid: false },
  { token: "${·name}", kind: "document", valid: false },
  { token: "$key", kind: "document", valid: false },
  { token: "${}", kind: "document", valid: false },
  { token: "${.key}", kind: "document", valid: false },
  { token: "${key.}", kind: "document", valid: false },
  { token: "${key/path}", kind: "document", valid: false },
  { token: "${key}suffix", kind: "document", valid: false },
  { token: "$()", kind: "partial", valid: false },
  { token: "$(key..value)", kind: "partial", valid: false },
  { token: "$(key.value/path)", kind: "partial", valid: false },
  { token: "$(-leading)", kind: "partial", valid: false },
  { token: "$(name.:child)", kind: "partial", valid: false },
  { token: "prefix$(key)", kind: "partial", valid: false },
];

const root = resolve(__dirname, "../..");

test("the TextMate grammar agrees with the References 2.1 scanner", async () => {
  const patterns = await editorPatterns();

  for (const example of CASES) {
    const scanned = scanReferenceTokens2(example.token, undefined);
    const scannerAccepts =
      scanned.length === 1 &&
      scanned[0].token === example.token &&
      (scanned[0].documentPath === undefined ? "partial" : "document") ===
        example.kind;
    expect(scannerAccepts, `scanner: ${example.token}`).toBe(example.valid);

    for (const [editor, byKind] of Object.entries(patterns)) {
      for (const kind of ["document", "partial"] as const) {
        expect(
          fullMatch(byKind[kind], example.token),
          `${editor}/${kind}: ${example.token} with ${byKind[kind]}`,
        ).toBe(example.valid && example.kind === kind);
      }
    }
  }
});

async function editorPatterns(): Promise<
  Record<string, Record<TokenKind, string>>
> {
  const textMate = JSON.parse(
    await Bun.file(
      resolve(root, "editors/vscode/syntaxes/lima.tmLanguage.json"),
    ).text(),
  ) as {
    repository: Record<string, { match: string }>;
  };
  return {
    vscode: {
      document: textMate.repository["reference-document"].match,
      partial: textMate.repository["reference-partial"].match,
    },
  };
}

function fullMatch(pattern: string, token: string): boolean {
  return new RegExp(`^(?:${fragmentToJavaScript(pattern)})$`, "u").test(token);
}
