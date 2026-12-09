// Web Image output -> the files the extension loads (apexdiag.mjs, apexdiag.wasm, stdlib.json).
// Web Image's wrapper is a classic script that starts the VM itself with command-line arguments;
// the dist copy is an ES module exporting the start, so the extension's worker decides when to
// start and where the .wasm is.
// Usage: node make-dist.mjs <apexdiag.js> <apexdiag.js.wasm> <stdlib.json> <outDir>
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [jsPath, wasmPath, stdlibPath, outDir] = process.argv.slice(2);
const js = readFileSync(jsPath, 'utf8');
const marker = js.lastIndexOf('function load_cmd_args()');
const start = js.lastIndexOf('(function() {', marker);
if (marker < 0 || start < 0) throw new Error('Unexpected Web Image wrapper layout');
const module =
  js.slice(0, start) +
  'export function startApexDiagnostics(wasmUrl) {\n' +
  '  const config = new GraalVM.Config();\n' +
  '  config.wasm_path = wasmUrl;\n' +
  '  return GraalVM.run([], config);\n' +
  '}\n';
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'apexdiag.mjs'), module);
copyFileSync(wasmPath, join(outDir, 'apexdiag.wasm'));
copyFileSync(stdlibPath, join(outDir, 'stdlib.json'));
console.log(`engine files in ${outDir}`);
