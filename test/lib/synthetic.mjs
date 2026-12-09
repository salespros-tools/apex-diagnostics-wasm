// Synthetic cases: small Apex sources against a fixture org, with the exact expected output.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { internalErrors, runCheck } from './session.mjs';
import { projectFetcher } from './project.mjs';

const text = (v) => (Array.isArray(v) ? v.join('\n') : v);
const lowerMap = (o = {}) => new Map(Object.entries(o).map(([k, v]) => [k.toLowerCase(), text(v)]));
const lowerSet = (a = []) => new Set(a.map((x) => x.toLowerCase()));

/**
 * A fixture org: { sobjects: { Name: lines }, classes: { name or "ns.name": source },
 * labels: ["ns.name" | ".name"], pages, flows: ["ns.name" | ".name"], namespaces, fail: ["kind:key"] }.
 */
export function fixtureEnv(org = {}) {
  return {
    sobjects: lowerMap(org.sobjects),
    classes: lowerMap(org.classes),
    labels: lowerSet(org.labels),
    pages: lowerSet(org.pages),
    flows: lowerSet(org.flows),
    namespaces: lowerSet(org.namespaces),
    fail: new Set(org.fail ?? []),
  };
}

/**
 * Runs every test/synthetic/*.json file. A file: { description, org, cases: [case] }. A case:
 *   name, kind ("anon" | "class" | "trigger"), apiVersion (0 = newest), source (string or lines),
 *   expect: ["line:column message", ...] or "incomplete" (inputs stayed missing),
 *   org: replaces the file's org from this case on; reset: true calls the session's reset first.
 * The session is reset before each file, so files do not share org inputs.
 * Returns [{ file, name, ok, detail }].
 */
export function runSynthetic(session, dir) {
  const results = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const spec = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    session.reset();
    let env = fixtureEnv(spec.org);
    for (const c of spec.cases) {
      if (c.reset) session.reset();
      if (c.org) env = fixtureEnv(c.org);
      const source = text(c.source);
      const r = runCheck(session, projectFetcher(env), source, c.kind ?? 'anon', c.apiVersion ?? 0);
      const internal = internalErrors(r.output);
      const actual = r.complete ? r.diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) : 'incomplete';
      const ok = internal.length === 0 && JSON.stringify(actual) === JSON.stringify(c.expect);
      const detail = ok ? '' : `expected ${JSON.stringify(c.expect)}\n      actual   ${JSON.stringify(actual)}${internal.length ? `\n      internal ${internal.join(' | ')}` : ''}`;
      results.push({ file, name: c.name, ok, detail });
    }
  }
  return results;
}
