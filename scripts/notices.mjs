// SPDX-License-Identifier: MIT
// Writes THIRD_PARTY_NOTICES.txt for a release: this repository's licence, THIRD_PARTY_NOTICES.md,
// every text in licenses/, and the OpenJDK legal/ notices of each JDK module that has classes in
// the image (from bom.json).
// Usage: node notices.mjs --bom <bom.json> --jdk <labsjdk home> --out <file>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: { bom: { type: 'string' }, jdk: { type: 'string' }, out: { type: 'string' } },
});
if (!args.bom || !args.jdk || !args.out) {
  console.error('Usage: node notices.mjs --bom <bom.json> --jdk <labsjdk home> --out <file>');
  process.exit(2);
}
const root = new URL('..', import.meta.url).pathname;
const bom = JSON.parse(readFileSync(args.bom, 'utf8'));
const modules = [
  ...new Set(
    bom.classes
      .map((c) => /^jdk:([^/]+)\//.exec(c.file ?? '')?.[1])
      .filter(Boolean),
  ),
].sort();

const parts = [];
const add = (title, text) => parts.push(`${'='.repeat(78)}\n${title}\n${'='.repeat(78)}\n\n${text.trimEnd()}\n`);
add('apex-diagnostics-wasm (LICENSE)', readFileSync(join(root, 'LICENSE'), 'utf8'));
add('THIRD_PARTY_NOTICES.md', readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'));
for (const f of readdirSync(join(root, 'licenses')).sort()) {
  add(`licenses/${f}`, readFileSync(join(root, 'licenses', f), 'utf8'));
}
for (const m of modules) {
  // legal/<module>/ holds the module's notices; LICENSE and the like link to java.base's copies.
  const dir = join(args.jdk, 'legal', m);
  for (const f of readdirSync(dir).sort()) {
    add(`OpenJDK (labsjdk) legal/${m}/${f}`, readFileSync(join(dir, f), 'utf8'));
  }
}
writeFileSync(args.out, parts.join('\n'));
console.log(`notices: ${parts.length} sections, JDK modules: ${modules.join(', ')}`);
