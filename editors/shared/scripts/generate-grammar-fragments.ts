import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ARRAY_DASH,
  BOOLEAN,
  COMMENT,
  DATE,
  DOCUMENT_REFERENCE,
  FLOW_MAPPING_START,
  FLOW_MAPPING_NEXT,
  MAPPING_KEY,
  NULL,
  NUMBER,
  PARTIAL_REFERENCE,
  PLAIN_BLOCK,
  PLAIN_FLOW,
} from "../grammar-fragments.js";

const ROOT = resolve(__dirname, "../../..");
const TEXTMATE = resolve(
  ROOT,
  "editors/vscode/syntaxes/lima.tmLanguage.json",
);
const source = readFileSync(TEXTMATE, "utf8");
const lines = source.split("\n");
for (const [marker, pattern] of [
  ["textmate-comment", COMMENT],
  ["textmate-mapping-key", MAPPING_KEY],
  ["textmate-array-dash", ARRAY_DASH],
  ["textmate-document-reference", DOCUMENT_REFERENCE],
  ["textmate-partial-reference", PARTIAL_REFERENCE],
  ["textmate-flow-mapping-start", FLOW_MAPPING_START],
  ["textmate-flow-mapping-next", FLOW_MAPPING_NEXT],
  ["textmate-plain-block", PLAIN_BLOCK],
  ["textmate-plain-flow", PLAIN_FLOW],
  ["textmate-null", NULL],
  ["textmate-boolean", BOOLEAN],
  ["textmate-date", DATE],
  ["textmate-number", NUMBER],
]) {
  const markerLine = `GENERATED:${marker}"`;
  const index = lines.findIndex((line) => line.includes(markerLine));
  if (index < 0 || !/^\s*"(?:begin|match)": "/.test(lines[index + 1])) {
    throw new Error(`Missing generated match for ${marker}`);
  }
  if (lines.slice(index + 1).some((line) => line.includes(markerLine))) {
    throw new Error(`Duplicate marker ${marker}`);
  }
  lines[index + 1] = lines[index + 1].replace(/"(begin|match)": ".*"/, (_, field) => `"${field}": ${JSON.stringify(pattern)}`);
}
const generated = lines.join("\n");
JSON.parse(generated);
if (process.argv.includes("--check")) {
  if (generated !== source) throw new Error("The generated TextMate patterns are stale");
} else if (generated !== source) writeFileSync(TEXTMATE, generated);
