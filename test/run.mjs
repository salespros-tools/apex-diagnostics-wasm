#!/usr/bin/env node
// Regression suite for the Apex diagnostics engine (Jorje compiled to WebAssembly).
// Usage: node test/run.mjs --dist <engine dir> --apex-recipes <checkout> [--write-baseline]
// Exits non-zero on any failure. See test/README.md.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { applyMutant, mutantsOf } from './lib/mutate.mjs';
import { loadProject, projectFetcher } from './lib/project.mjs';
import { internalErrors, loadEngine, runCheck } from './lib/session.mjs';
import { runSynthetic } from './lib/synthetic.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({
  options: {
    dist: { type: 'string' },
    'apex-recipes': { type: 'string' },
    'write-baseline': { type: 'boolean', default: false },
  },
});
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`Node 24 or later is required, this is ${process.version}`);
  process.exit(2);
}
if (!args.dist || !args['apex-recipes']) {
  console.error('usage: node test/run.mjs --dist <engine dir> --apex-recipes <checkout> [--write-baseline]');
  process.exit(2);
}
const dist = resolve(args.dist);
const corpusDir = resolve(args['apex-recipes']);
const started = performance.now();
const failures = [];
const notes = [];
const fail = (msg) => failures.push(msg);

// The corpus must be the pinned commit: the clean set and the mutants depend on it.
const pinned = { commit: /^APEX_RECIPES_COMMIT=(\w+)$/m.exec(readFileSync(join(HERE, '../pins.env'), 'utf8'))?.[1] };
let head = '';
try {
  head = execFileSync('git', ['-C', corpusDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  head = '(not a git checkout)';
}
if (head !== pinned.commit) fail(`apex-recipes checkout is at ${head}, expected ${pinned.commit}`);

const t0 = performance.now();
const session = await loadEngine(dist);
const loadMs = performance.now() - t0;

// 1. Synthetic cases.
const synthetic = runSynthetic(session, join(HERE, 'synthetic'));
for (const r of synthetic.filter((x) => !x.ok)) fail(`synthetic ${r.file} "${r.name}"\n      ${r.detail}`);

// 2. apex-recipes false positives: every file not excluded must check clean.
session.reset();
const env = loadProject(corpusDir, readFileSync(join(HERE, 'schema/standard-objects.txt'), 'utf8'));
const fetch = projectFetcher(env);
const excluded = new Map(
  readFileSync(join(HERE, 'apex-recipes/excluded.txt'), 'utf8')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => {
      const [file, ...reason] = l.trim().split(/\s+/);
      return [file, reason.join(' ')];
    }),
);
for (const f of excluded.keys()) if (!env.files.some((x) => x.name === f)) fail(`excluded.txt names ${f}, which the corpus lacks`);
const clean = [];
let falsePositives = 0;
const t1 = performance.now();
for (const f of env.files) {
  const r = runCheck(session, fetch, f.source, f.kind, f.apiVersion);
  const internal = internalErrors(r.output);
  if (internal.length) fail(`apex-recipes ${f.name}: engine failure ${internal.join(' | ')}`);
  if (excluded.has(f.name)) {
    if (r.complete && r.diagnostics.length === 0) notes.push(`${f.name} is excluded but now checks clean: remove it from excluded.txt`);
    continue;
  }
  if (!r.complete) {
    fail(`apex-recipes ${f.name}: incomplete, inputs never settled: ${r.missing.map((m) => m.join(':')).join(', ')}`);
  } else if (r.diagnostics.length) {
    falsePositives += r.diagnostics.length;
    fail(`apex-recipes ${f.name}: false positives\n${r.diagnostics.map((d) => `      ${d.line}:${d.column} ${d.message}`).join('\n')}`);
  } else clean.push(f);
}
const fpMs = performance.now() - t1;

// 3. Recall: mutants of the clean files, each must be reported on its line.
const baselinePath = join(HERE, 'apex-recipes/recall-baseline.json');
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const known = new Map(baseline.knownMisses.map((m) => [m.id, m.reason]));
const byKind = {};
const missed = [];
const t2 = performance.now();
for (const f of clean) {
  for (const m of mutantsOf(f.name, f.source)) {
    const id = `${f.name}#${m.kind}`;
    const source = applyMutant(f.source, m);
    const r = runCheck(session, fetch, source, f.kind, f.apiVersion);
    const hit = r.complete && r.diagnostics.some((d) => d.line === m.line);
    const s = (byKind[m.kind] ??= { found: 0, total: 0 });
    s.total++;
    if (hit) s.found++;
    else missed.push({ id, line: m.line, got: r.complete ? r.diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) : 'incomplete' });
  }
}
const recallMs = performance.now() - t2;
const total = Object.values(byKind).reduce((a, s) => a + s.total, 0);
const found = total - missed.length;
const recall = total ? found / total : 0;
const pct = (x) => `${(100 * x).toFixed(1)}%`;
if (args['write-baseline']) {
  baseline.found = found;
  baseline.total = total;
  baseline.recall = Math.floor(recall * 1e4) / 1e4;
  baseline.knownMisses = missed.map((m) => ({ id: m.id, reason: known.get(m.id) ?? 'TODO: explain this miss' }));
  writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + '\n');
  notes.push(`wrote ${baselinePath}`);
} else {
  if (recall < baseline.recall) fail(`recall ${pct(recall)} (${found}/${total}) is below the baseline ${pct(baseline.recall)} (${baseline.found}/${baseline.total})`);
  for (const m of missed.filter((x) => !known.has(x.id))) {
    fail(`recall: new miss ${m.id} (expected line ${m.line}), engine reported ${JSON.stringify(m.got)}`);
  }
  const missedIds = new Set(missed.map((m) => m.id));
  for (const id of known.keys()) if (!missedIds.has(id)) notes.push(`known miss ${id} is now found: run with --write-baseline`);
}

// Scorecard.
const ms = (x) => `${(x / 1000).toFixed(1)} s`;
const passed = synthetic.filter((x) => x.ok).length;
console.log(`Apex diagnostics regression suite (engine ${dist}, loaded in ${ms(loadMs)})`);
console.log(`synthetic     ${passed}/${synthetic.length} cases pass`);
console.log(`apex-recipes  ${env.files.length} files: ${clean.length} clean, ${excluded.size} excluded, ${env.files.length - excluded.size - clean.length} with errors (${falsePositives} false positives), ${ms(fpMs)}`);
console.log(`recall        ${found}/${total} = ${pct(recall)} (baseline ${pct(baseline.recall)}), ${ms(recallMs)}`);
for (const [k, s] of Object.entries(byKind)) console.log(`  ${k.padEnd(10)}  ${s.found}/${s.total}`);
for (const n of notes) console.log(`note: ${n}`);
for (const f of failures) console.log(`FAIL ${f}`);
console.log(`${failures.length ? `FAILED (${failures.length})` : 'PASSED'} in ${ms(performance.now() - started)}`);
process.exit(failures.length ? 1 : 0);
