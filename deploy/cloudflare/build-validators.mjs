import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import standaloneCode from "ajv/dist/standalone/index.js";
const schemas = JSON.parse(
  fs.readFileSync(new URL(".cloud-data/contracts.json", import.meta.url), "utf8"),
);
const ajv = new Ajv({
  strict: false,
  strictNumbers: true,
  allErrors: true,
  useDefaults: true,
  code: { source: true, esm: true, formats: undefined },
});
// Inline these common formats so the Worker bundle needs no runtime eval.
addFormats(ajv, { mode: "fast" });
const names = {};
for (const [name, schema] of Object.entries(schemas)) {
  schema.$id = name;
  ajv.addSchema(schema, name);
  names[name] = name;
}
await build({
  stdin: {
    contents: standaloneCode(ajv, names),
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    sourcefile: "validators-source.js",
  },
  outfile: fileURLToPath(new URL("generated/validators.mjs", import.meta.url)),
  bundle: true,
  format: "esm",
  platform: "browser",
});
