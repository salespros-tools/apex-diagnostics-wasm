// Port of the extension's engine session (engine-session.ts), diagnostics parser (diagnostics.ts)
// and worker round loop (apexDiagnostics.worker.ts), so the suite drives the engine exactly as the
// extension does: the engine asks synchronously, unknown inputs answer PENDING, the check runs
// again after the inputs were fetched, at most MAX_ROUNDS times.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The engine's own marker for "not known yet" (Java `Host.PENDING`). */
export const ENGINE_PENDING = '\u0001pending';
/** Same as the worker: each round fetches what the previous one asked for. */
export const MAX_ROUNDS = 6;

/** Set lookups answer from one fetched list each. */
const SET_KINDS = { label: 'labels', page: 'pages', flow: 'flows', namespace: 'namespaces' };

export class EngineSession {
  #values = new Map();
  #sets = new Map();
  #missing = new Map();

  constructor(call, stdlib) {
    this.call = call;
    this.stdlib = stdlib;
  }

  /** The engine host callback (`globalThis.__spApexDiagHost`). */
  lookup = (kind, key) => {
    switch (kind) {
      case 'stdlib':
        return this.stdlib.types[key] ?? null;
      case 'stdlibns':
        return this.stdlib.namespaces[key] ?? null;
      case 'namespaces': {
        const all = this.#set('namespaces');
        return all ? [...all].join('\n') : ENGINE_PENDING;
      }
      default: {
        const setName = SET_KINDS[kind];
        if (setName) {
          const set = this.#set(setName);
          // "*": the org's list could not be read, so every name counts as present.
          return set ? (set.has(key) || set.has('*') ? '' : null) : ENGINE_PENDING;
        }
        const id = `${kind}\u0001${key}`;
        if (this.#values.has(id)) return this.#values.get(id) ?? null;
        this.#missing.set(id, [kind, key]);
        return ENGINE_PENDING;
      }
    }
  };

  #set(name) {
    const set = this.#sets.get(name);
    if (!set) this.#missing.set(`set\u0001${name}`, ['set', name]);
    return set;
  }

  /** Runs one check; `missing` lists what the engine asked for and did not get. */
  check(source, kind, apiVersion) {
    this.#missing = new Map();
    const output = this.call(['check', kind, apiVersion > 0 ? String(apiVersion) : '', source].join('\u0001'));
    return { output, missing: [...this.#missing.values()] };
  }

  /** entries: [kind, key, value | null]; a "set" value is one name per line. */
  add(entries) {
    for (const [kind, key, value] of entries) {
      if (kind === 'set') this.#sets.set(key, new Set((value ?? '').split('\n').filter(Boolean)));
      else this.#values.set(`${kind}\u0001${key}`, value);
    }
  }

  reset() {
    this.#values.clear();
    this.#sets.clear();
    this.call('reset');
  }
}

/**
 * Loads the engine once per process. The Web Image runtime reads its .wasm with Node's fs when
 * `require` exists. Returns the session; `globalThis.__spApexDiagHost` routes to it.
 */
export async function loadEngine(dist) {
  globalThis.require = createRequire(import.meta.url);
  const stdlib = JSON.parse(readFileSync(join(dist, 'stdlib.json'), 'utf8'));
  let session = null;
  const ready = new Promise((resolve) => {
    globalThis.__spApexDiagReady = resolve;
  });
  globalThis.__spApexDiagHost = (kind, key) => session?.lookup(kind, key) ?? null;
  const engine = await import(pathToFileURL(join(dist, 'apexdiag.mjs')).href);
  await engine.startApexDiagnostics(join(dist, 'apexdiag.wasm'));
  session = new EngineSession(await ready, stdlib);
  return session;
}

/**
 * What the worker and client do together: check, fetch what is missing, check again.
 * fetch(kind, key) answers one request: a string, null (absent), or undefined (the fetch failed,
 * so the request stays unanswered, as the client does on an error).
 * Returns { complete, output, rounds, diagnostics }.
 */
export function runCheck(session, fetch, source, kind, apiVersion = 0) {
  for (let round = 1; ; round++) {
    const { output, missing } = session.check(source, kind, apiVersion);
    if (missing.length === 0 || round === MAX_ROUNDS) {
      const complete = missing.length === 0;
      return { complete, output, rounds: round, missing, diagnostics: complete ? parseEngineDiagnostics(output, source) : [] };
    }
    const entries = [];
    for (const [k, key] of missing) {
      const value = fetch(k, key);
      if (value !== undefined) entries.push([k, key, value]);
    }
    session.add(entries);
  }
}

/**
 * Parses the engine's output: one diagnostic per line, "start\tend\tline\tcolumn\tmessage",
 * where start/end are offsets (end exclusive) or -1. Engine failures ("INTERNAL ...") are not
 * diagnostics about the user's code and are dropped.
 */
export function parseEngineDiagnostics(output, source) {
  const result = [];
  for (const row of output.split('\n')) {
    if (!row) continue;
    const [start, end, line, column, ...rest] = row.split('\t');
    const message = rest.join('\t');
    if (message.startsWith('INTERNAL ')) continue;
    const lineNumber = Number(line);
    const columnNumber = Number(column);
    let from = Number(start);
    let to = Number(end);
    if (!(from >= 0)) {
      from = offsetOf(source, lineNumber, columnNumber);
      to = from;
    }
    from = clamp(from, 0, source.length);
    to = clamp(Math.max(to, from), from, source.length);
    if (to === from) to = wordEnd(source, from);
    result.push({ from, to, line: Math.max(lineNumber, 1), column: Math.max(columnNumber, 1), message });
  }
  return result;
}

/** Engine failures, which parseEngineDiagnostics drops but the suite must see. */
export function internalErrors(output) {
  return output.split('\n').filter((row) => row.split('\t').slice(4).join('\t').startsWith('INTERNAL '));
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function offsetOf(source, line, column) {
  let offset = 0;
  for (let i = 1; i < line; i++) {
    const next = source.indexOf('\n', offset);
    if (next < 0) return source.length;
    offset = next + 1;
  }
  return Math.min(offset + Math.max(column - 1, 0), source.length);
}

/** A zero-width diagnostic marks the identifier (or character) it starts at. */
function wordEnd(source, from) {
  let to = from;
  while (to < source.length && /\w/.test(source.charAt(to))) to++;
  return to > from ? to : Math.min(from + 1, source.length);
}
