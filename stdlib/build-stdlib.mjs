// Builds stdlib.json ({ namespaces: { system: 'System' }, types: { 'system.math': source } }) from the
// Apex standard-library stubs in the jorje jar, which the jorje parser alone cannot use as they are.
//
// 0. Merge from Salesforce's apex-language-support standard library (BSD-3), which keeps what the
//    jorje stubs drop: class hierarchy (extends/implements, virtual/abstract) and about 350 types
//    the jar lacks (AuraHandledException, Database.Stateful, InstallHandler, ...).
// 1. Automatic fixes for stubs jorje cannot parse:
//    - methods named after DML keywords become kw__<name> (engine KeywordMethods maps calls back);
//    - parameters named after keywords get a trailing underscore.
// 2. Hand-written replacements from stdlib-patches/ (generic interfaces and the like) win.
// Prints every patch so the patch set stays reviewable.
//
// Usage: node build-stdlib.mjs --jorje <dir> --als <dir> [--patches <dir>] --out <stdlib.json>
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    jorje: { type: 'string' },
    als: { type: 'string' },
    patches: { type: 'string', default: fileURLToPath(new URL('stdlib-patches', import.meta.url)) },
    out: { type: 'string' },
  },
});
if (!args.jorje || !args.als || !args.out) {
  console.error(
    'Usage: node build-stdlib.mjs --jorje <dir> --als <dir> [--patches <dir>] --out <stdlib.json>',
  );
  process.exit(1);
}

const isDir = (p) => statSync(p).isDirectory();
// readdirSync returns names in byte order, which fixes the key order of stdlib.json.
const list = (dir) => readdirSync(dir);
// The output was first produced by Python text-mode reads, which turn CRLF and CR into LF; a file
// that no step rewrites keeps its original line endings.
const normalize = (text) => text.replace(/\r\n?/g, '\n');
const readText = (p) => normalize(readFileSync(p, 'utf8'));

// In-memory output tree, looked up case-insensitively because the original ran on a case-insensitive
// file system: a write to an existing namespace or file keeps the existing spelling.
const tree = new Map();
const nsDir = (ns) => {
  let dir = tree.get(ns.toLowerCase());
  if (!dir) tree.set(ns.toLowerCase(), (dir = { name: ns, files: new Map() }));
  return dir;
};
const writeFile = (ns, f, text) => {
  const files = nsDir(ns).files;
  const entry = files.get(f.toLowerCase());
  if (entry) entry.raw = text;
  else files.set(f.toLowerCase(), { name: f, raw: text });
};
const fileEntry = ([ns, f]) => tree.get(ns.toLowerCase())?.files.get(f.toLowerCase());
const readEntry = (loc) => normalize(fileEntry(loc).raw);

for (const ns of list(args.jorje)) {
  for (const f of list(join(args.jorje, ns)))
    writeFile(ns, f, readFileSync(join(args.jorje, ns, f), 'utf8'));
}

// Built into jorje itself; a stub would shadow the built-in type.
const BUILT_IN = new Set(
  'object string integer long double decimal boolean date datetime time id blob list set map sobject trigger currency'
    .split(' ')
    .map((n) => `system.${n}`),
);
const HDR_SOURCE = String.raw`^(\s*)global\b([^{\n]*?)\b(class|interface|enum)\s+(\w+)([^{\n]*)\{`;
const hdrSearch = (text) => new RegExp(HDR_SOURCE, 'm').exec(text);
const GENERIC_RAW = {
  'system.iterator': 'System.Iterator<Object>',
  'system.iterable': 'System.Iterable<Object>',
  'system.comparator': 'System.Comparator<Object>',
};

const indexTypes = (entries) => {
  const d = new Map();
  for (const [ns, files] of entries) {
    for (const f of files)
      if (f.endsWith('.cls')) d.set(`${ns}.${f.slice(0, -4)}`.toLowerCase(), [ns, f]);
  }
  return d;
};

const stripDocs = (t) => t.replace(/\/\*.*?\*\//gs, '');

// Raw references to the interfaces made generic below would not resolve; give them <Object>.
const parents = (tail) =>
  tail.replace(
    /System\.(Iterator|Iterable|Comparator)\b(?!<)/gi,
    (m) => GENERIC_RAW[m.toLowerCase()] ?? m,
  );

const EXC_METHODS = new Set([
  'equals',
  'hashcode',
  'tostring',
  'getcause',
  'getlinenumber',
  'getmessage',
  'getstacktracestring',
  'gettypename',
  'initcause',
  'setmessage',
]);

// An apex-language-support stub in the jorje stub dialect: no bodies, no Object methods.
const sanitize = (source) => {
  const body = stripDocs(source);
  const isIface = /\binterface\s+\w+/.test(body);
  const out = [];
  for (let line of body.split('\n')) {
    const m =
      /^\s*(?:global\s+|virtual\s+|abstract\s+|static\s+|override\s+)*[\w.<>, [\]]+\s+(\w+)\s*\(/.exec(
        line,
      );
    if (m && EXC_METHODS.has(m[1].toLowerCase())) continue;
    if (isIface) line = line.replace(/^(\s*)(?:virtual|abstract)\s+/, '$1');
    line = line.replace(/\)\s*\{[^{}]*\}\s*$/, ') { }');
    // Raw collections and other spellings the jorje parser rejects.
    line = line.replace(/\b(List|Set)\b(?!\s*<)(?=\s+\w)/g, '$1<Object>');
    line = line.replace(/\bMap\b(?!\s*<)(?=\s+\w)/g, 'Map<String,Object>');
    if (!line.includes('<')) line = line.replace(/(\w)\s+>\s+(\w)/g, '$1 $2');
    line = line.replace(/\b(limit|null)(\s*[;,)=])/g, '$1_$2');
    line = line.replace(/\s*<\s*/g, '<');
    line = line.replace(/\s+>/g, '>');
    out.push(line);
  }
  return out
    .join('\n')
    .replace(
      new RegExp(HDR_SOURCE, 'm'),
      (_, indent, mods, kind, name, tail) =>
        `${indent}global${mods}${kind} ${name}${parents(tail)}{`,
    );
};

const MEMBER =
  /^\s*global\s+(?:static\s+|virtual\s+|abstract\s+|override\s+)*([\w.<>, [\]]+?)\s+(\w+)\s*(\(([^)]*)\)|;|\{)/;

// [key, line] for members directly inside the first type declaration.
const topLevelMembers = (text) => {
  const out = [];
  let depth = 0;
  for (const line of stripDocs(text).split('\n')) {
    if (depth === 1) {
      const m = MEMBER.exec(line);
      if (m && !['class', 'interface', 'enum'].includes(m[2].toLowerCase())) {
        let key;
        if (m[3].startsWith('(')) {
          const params = m[4].trim();
          key = `m:${m[2].toLowerCase()}:${params ? params.split(',').length : 0}`;
        } else {
          key = `f:${m[2].toLowerCase()}:0`;
        }
        out.push([key, line]);
      }
    }
    depth += line.split('{').length - line.split('}').length;
  }
  return out;
};

const missingMembers = (jorjeText, alsText) => {
  const have = new Set(topLevelMembers(jorjeText).map(([k]) => k));
  const haveNames = new Set([...have].map((k) => k.split(':')[1]));
  const extra = [];
  for (const [k, line] of topLevelMembers(alsText)) {
    const [kind, name] = k.split(':');
    if (have.has(k) || ['equals', 'hashcode', 'tostring', 'clone'].includes(name)) continue;
    if (kind === 'f' && haveNames.has(name)) continue;
    const trimmed = line.trimEnd();
    if (!(trimmed.endsWith('}') || trimmed.endsWith(';')) || line.includes('<>')) continue;
    extra.push(line);
    have.add(k);
  }
  return extra;
};

const hasWord = (w, text) => new RegExp(`\\b${w}\\b`).test(text);

let mergedHeaders = 0;
let added = 0;
let filled = 0;
let membersAdded = 0;

const jor = indexTypes(
  [...tree.values()].map((d) => [d.name, [...d.files.values()].map((e) => e.name)]),
);
const alsDirs = list(args.als).filter((ns) => isDir(join(args.als, ns)));
const als = indexTypes(alsDirs.map((ns) => [ns, list(join(args.als, ns))]));
const alsText = (ns, f) => stripDocs(readText(join(args.als, ns, f)));

const extended = new Set();
for (const [ns, f] of als.values()) {
  const m = hdrSearch(alsText(ns, f));
  const e = m && /\bextends\s+([\w.]+)/.exec(m[5]);
  if (e) extended.add(e[1].includes('.') ? e[1].toLowerCase() : `${ns}.${e[1]}`.toLowerCase());
}

for (const k of [...als.keys()].sort()) {
  const [ns, f] = als.get(k);
  const a = alsText(ns, f);
  const am = hdrSearch(a);
  if (jor.has(k)) {
    const loc = jor.get(k);
    let j = readEntry(loc);
    let jm = hdrSearch(j);
    if (!am || !jm) continue;
    let jbody = stripDocs(j);
    jbody = jbody.slice(jbody.indexOf('{') + 1, jbody.lastIndexOf('}'));
    if (!jbody.trim() && jm[3] !== 'enum' && /\w\s*\(/.test(a.slice(am.index + am[0].length))) {
      // The jar's stub is empty (members hidden); apex-language-support lists them.
      writeFile(...loc, sanitize(a));
      filled++;
      continue;
    }
    const jMods = jm[2];
    let mods = jMods;
    for (const w of ['virtual', 'abstract']) {
      if (hasWord(w, am[2]) && !hasWord(w, jMods)) mods = ` ${w}${mods}`;
    }
    let tail = jm[5];
    if (/extends|implements/.test(am[5]) && am[5].trim() !== jm[5].trim())
      tail = ` ${parents(am[5].trim())} `;
    let changedMethods = false;
    // Members the jar's stub lacks (DescribeFieldResult.getSObjectField and others).
    if (am[3] === 'class' || am[3] === 'interface') {
      const extra = missingMembers(j, sanitize(a));
      if (extra.length) {
        const cut = j.trimEnd().lastIndexOf('}');
        j = `${j.slice(0, cut)}${extra.join('\n')}\n${j.slice(cut)}`;
        jm = hdrSearch(j);
        membersAdded += extra.length;
        changedMethods = true;
      }
    }
    if (am[3] === 'class') {
      for (const vm of a.matchAll(
        /^\s*global\s+(?:override\s+)?(virtual|abstract)\s+[\w.<>, [\]]+?\s+(\w+)\s*\(/gm,
      )) {
        const name = vm[2];
        if (['equals', 'hashcode', 'tostring'].includes(name.toLowerCase())) continue;
        const re = new RegExp(
          String.raw`^(\s*global\s+)(?!virtual|abstract|static)([\w.<>, \[\]]+?\s+${name}\s*\()`,
          'gm',
        );
        const j2 = j.replace(re, (_, pre, rest) => `${pre}${vm[1]} ${rest}`);
        if (j2 !== j) {
          j = j2;
          changedMethods = true;
        }
      }
      jm = hdrSearch(j);
    }
    if (mods !== jMods || tail !== jm[5] || changedMethods) {
      j = `${j.slice(0, jm.index)}${jm[1]}global${mods}${jm[3]} ${jm[4]}${tail}{${j.slice(jm.index + jm[0].length)}`;
      writeFile(...loc, j);
      mergedHeaders++;
    }
  } else if (!BUILT_IN.has(k) && am) {
    writeFile(ns, f, sanitize(a));
    added++;
  }
}
// A stub class that another stub extends must be extendable.
for (const k of extended) {
  if (!jor.has(k)) continue;
  const loc = jor.get(k);
  const j = readEntry(loc);
  const jm = hdrSearch(j);
  if (jm && jm[3] === 'class' && !/\b(virtual|abstract)\b/.test(jm[2])) {
    const header = `${jm[1]}global virtual${jm[2]}class ${jm[4]}${jm[5]}{`;
    writeFile(...loc, `${j.slice(0, jm.index)}${header}${j.slice(jm.index + jm[0].length)}`);
  }
}
console.log(
  'apex-language-support: headers merged',
  mergedHeaders,
  'types added',
  added,
  'empty stubs filled',
  filled,
  'members added',
  membersAdded,
);

const KW = 'insert|update|upsert|delete|undelete|merge';
const PARAM_KW = 'limit';
const methodRe = new RegExp(String.raw`^(\s*global\s[^(=]*?\s)(${KW})(\s*\()`, 'gmi');
const paramRe = new RegExp(String.raw`([(,]\s*[\w.<>, ]+?\s)(${PARAM_KW})(\s*[,)])`, 'gi');
let changed = 0;
for (const dir of tree.values()) {
  for (const entry of dir.files.values()) {
    const s = normalize(entry.raw);
    // Typo in the jar's System.Test stub.
    let t = s.replaceAll('System.PagerReference', 'System.PageReference');
    // Inner-class constructors are spelled "global Outer.Inner()" in the jar's stubs.
    t = t.replace(/^(\s*global\s+)\w+\.(\w+)(\s*\()/gm, '$1$2$3');
    t = t.replace(methodRe, (_, pre, kw, open) => `${pre}kw__${kw}${open}`);
    let prev;
    while (prev !== t) {
      prev = t;
      t = t.replace(paramRe, (_, pre, kw, close) => `${pre}${kw}_${close}`);
    }
    if (t !== s) {
      changed++;
      entry.raw = t;
    }
  }
}

const walk = (dir) =>
  list(dir).flatMap((n) => (isDir(join(dir, n)) ? walk(join(dir, n)) : [join(dir, n)]));
for (const p of walk(args.patches)) {
  if (!p.endsWith('.cls')) continue;
  const rel = relative(args.patches, p);
  const [ns, f, ...rest] = rel.split('/');
  if (rest.length || !tree.has(ns.toLowerCase()))
    throw new Error(`Patch outside a stub namespace: ${rel}`);
  writeFile(ns, f, readFileSync(p, 'utf8'));
  console.log('patch', rel);
  changed++;
}

// Small corrections to single members, kept apart from whole-file patches (edits.json).
const editsPath = join(args.patches, 'edits.json');
if (existsSync(editsPath)) {
  for (const edit of JSON.parse(readFileSync(editsPath, 'utf8'))) {
    const [ns, name] = edit.type.split('/');
    const entry = fileEntry([ns, `${name}.cls`]);
    if (!entry) throw new Error(`Edit for a missing stub: ${edit.type}`);
    let text = normalize(entry.raw);
    for (const [from, to] of edit.replace ?? []) {
      if (!text.includes(from)) throw new Error(`Edit no longer applies to ${edit.type}: ${from}`);
      text = text.replace(from, to);
    }
    if (edit.add?.length) {
      const cut = text.trimEnd().lastIndexOf('}');
      text = `${text.slice(0, cut)}${edit.add.map((m) => `\t${m}\n`).join('')}${text.slice(cut)}`;
    }
    entry.raw = text;
    console.log('edit', edit.type);
    changed++;
  }
}
console.log('changed', changed);

const byName = (x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0);
const out = { namespaces: {}, types: {} };
for (const dir of [...tree.values()].sort(byName)) {
  out.namespaces[dir.name.toLowerCase()] = dir.name;
  for (const entry of [...dir.files.values()].sort(byName)) {
    if (entry.name.endsWith('.cls'))
      out.types[`${dir.name}.${entry.name.slice(0, -4)}`.toLowerCase()] = entry.raw;
  }
}
writeFileSync(args.out, JSON.stringify(out));
console.log(Object.keys(out.types).length, 'stubs');
