import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { outline } from "../../js/src/index.ts";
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
  { token: "${Autor/in}", kind: "document", valid: true },
  { token: "${key/path.more/x}", kind: "document", valid: true },
  { token: "$(key.value/path)", kind: "partial", valid: true },
  { token: "$(personen/zoë.name)", kind: "partial", valid: true },
  { token: "${\u0308mark}", kind: "document", valid: false },
  { token: "${*name}", kind: "document", valid: false },
  { token: "${·name}", kind: "document", valid: false },
  { token: "${/name}", kind: "document", valid: false },
  { token: "$key", kind: "document", valid: false },
  { token: "${}", kind: "document", valid: false },
  { token: "${.key}", kind: "document", valid: false },
  { token: "${key.}", kind: "document", valid: false },
  { token: "${key}suffix", kind: "document", valid: false },
  { token: "$()", kind: "partial", valid: false },
  { token: "$(key..value)", kind: "partial", valid: false },
  { token: "$(key./path)", kind: "partial", valid: false },
  { token: "$(-leading)", kind: "partial", valid: false },
  { token: "$(name.:child)", kind: "partial", valid: false },
  { token: "prefix$(key)", kind: "partial", valid: false },
];

test("a doubled dollar consumes the apparent reference opener", () => {
  const tokens = outline("s: $${home} $$$($p) $$$${name}").references;
  expect(tokens.map(ref => ref.kind)).toEqual(["escape", "escape", "escape", "escape"]);
});

const root = resolve(__dirname, "../..");

test("the TextMate patterns agree with the Lima reference scanner", async () => {
  const grammar = await Bun.file(resolve(root, "editors/vscode/syntaxes/lima.tmLanguage.json")).json();
  for (const { token, kind, valid } of CASES) {
    const scanned = outline(`value: ${token}`).references;
    expect(scanned.some(ref => ref.token === token && ref.kind === kind), token).toBe(valid);
    for (const category of ["document", "partial"]) {
      const pattern = grammar.repository[`reference-${category}`].match;
      const whole = new RegExp(`^(?:${fragmentToJavaScript(pattern)})$`, "u");
      expect(whole.test(token), token).toBe(valid && category === kind);
    }
  }
});
