import fs from "node:fs";
import { build } from "esbuild";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import standaloneCode from "ajv/dist/standalone/index.js";
const schemas = JSON.parse(
  fs.readFileSync(".cloud-data/contracts.json", "utf8"),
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
    resolveDir: process.cwd(),
    sourcefile: "validators-source.js",
  },
  outfile: "generated/validators.mjs",
  bundle: true,
  format: "esm",
  platform: "browser",
});
