import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ARRAY_DASH,
  BOOLEAN,
  COMMENT,
  DATE,
  DOCUMENT_REFERENCE,
  FLOW_MAPPING_KEY,
  MAPPING_KEY,
  NULL,
  NUMBER,
  PARTIAL_REFERENCE,
  PLAIN_WORD,
  WORD,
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
  ["textmate-flow-mapping-key", FLOW_MAPPING_KEY],
  ["textmate-plain-word", PLAIN_WORD],
  ["textmate-null", NULL],
  ["textmate-boolean", BOOLEAN],
  ["textmate-date", DATE],
  ["textmate-number", NUMBER],
  ["textmate-word", WORD],
]) {
  const markerLine = `GENERATED:${marker}"`;
  const index = lines.findIndex((line) => line.includes(markerLine));
  if (index < 0 || lines.slice(index + 1).some((line) => line.includes(markerLine)) || !/^\s*"match": /.test(lines[index + 1])) {
    throw new Error(`Missing generated match for ${marker}`);
  }
  lines[index + 1] = lines[index + 1].replace(/"match": ".*"/, () => `"match": ${JSON.stringify(pattern)}`);
}
const generated = lines.join("\n");
JSON.parse(generated);
if (generated !== source) writeFileSync(TEXTMATE, generated);
