// Validates CLI output documents against schemas/*.v1.json.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "schemas");
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
export const SCHEMAS = Object.fromEntries(
  readdirSync(dir)
    .filter((file) => file.endsWith(".v1.json"))
    .map((file) => [file.replace(/\.v1\.json$/, ""), ajv.compile(JSON.parse(readFileSync(path.join(dir, file), "utf8")))]),
);

/** Schema name of a document: the error envelope for exits 64/70, else its command. */
export function schemaFor(doc, exit) {
  // B-919: a command that is not built yet answers one refusal, whatever the command (exit 3).
  if (doc.failure === "precondition" && doc.reason === "not-built") return "not-built";
  // Refusals and errors print the envelope; `check` reports a block (exit 3) in its own document.
  // A run that a precondition refused (exit 3) is a run document, not an envelope (B-279), and so is
  // one that a write of the same script with an unknown outcome refused (`unresolved`, B-023), and a
  // dry run of a script the run would refuse (`blocked` or `protected`, B-275).
  if (doc.command === "run" && (doc.failure === "precondition" || doc.failure === "unresolved" || doc.dryRun === true)) return "run";
  // So is a discover that the wrapper's check refused at its first script or at a page (FIX-319).
  if (doc.command === "discover" && doc.failure === "precondition") return "discover";
  if ((exit === 3 || exit === 64 || exit === 70) && "failure" in doc) return "error";
  return doc.command.replace(/ /g, "-");
}

export function assertSchema(doc, exit) {
  assert.equal(doc.v, 1, "every document carries v:1");
  assert.equal(typeof doc.command, "string", "every document carries its command");
  const name = schemaFor(doc, exit);
  const validate = SCHEMAS[name];
  assert.ok(validate, `no schema for ${name}`);
  assert.ok(validate(doc), `${name}.v1.json: ${JSON.stringify(validate.errors)}\n${JSON.stringify(doc)}`);
}
