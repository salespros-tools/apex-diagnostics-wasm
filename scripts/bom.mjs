#!/usr/bin/env node
// Bill of materials for the GraalVM Web Image (native-image --tool:svm-wasm) build of apexdiag.
//
// It lists every class that the build reports put in the image, maps each class to the file it
// was compiled from, reads that file's licence header, and fails when a GPL file lacks the
// Classpath Exception or when a class cannot be mapped. It also maps the JS runtime files that
// Web Image copies into apexdiag.js.
//
// Inputs (all produced by one image build; see NOTES.md for the native-image flags):
//   --reports  dir with call_tree_methods_*.csv, used_classes_*.txt, analysis_heap_histogram_*.txt,
//              object_tree_*.txt, substitutions_*.csv (and optionally universe_analysis_*.txt)
//   --js       apexdiag.js            --wat  apexdiag.js.wat (default: <js>.wat)
//   --graal    oracle/graal checkout  --jdk  labsjdk home (reads lib/src.zip)
//   --graal-gen copy of the generated sources under <suite>/mxbuild/ (scripts/build.sh saves it
//              next to the GraalVM home); default: the mxbuild/ trees of the checkout
//   --jar      apex-jorje-lsp jar     --classes  our compiled classes dir
//   --out      output dir for bom.json and bom.md
// Node >= 24, no dependencies. Needs `unzip` on PATH.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

// ---------------------------------------------------------------------------------------------
// Tables you maintain.

// Classes from the Jorje jar have no source file. The jar has no licence files, so the licence
// comes from the upstream project of each package. First match wins.
const JAR_PACKAGES = [
  ['apex.', 'Salesforce Apex Jorje compiler', 'BSD-3-Clause', 'Salesforce Jorje (apex-jorje-lsp.jar); BSD-3-Clause reading per brief, confirm with counsel'],
  ['com.google.common.', 'Google Guava', 'Apache-2.0', 'upstream licence'],
  ['com.google.thirdparty.', 'Google Guava', 'Apache-2.0', 'upstream licence'],
  ['com.google.inject.', 'Google Guice', 'Apache-2.0', 'upstream licence'],
  ['com.google.gson.', 'Google Gson', 'Apache-2.0', 'upstream licence'],
  ['com.google.errorprone.', 'Error Prone annotations', 'Apache-2.0', 'upstream licence'],
  ['com.google.j2objc.', 'J2ObjC annotations', 'Apache-2.0', 'upstream licence'],
  ['org.antlr.runtime.', 'ANTLR 3 runtime', 'BSD-3-Clause', 'upstream licence'],
  ['org.antlr.stringtemplate.', 'StringTemplate 3', 'BSD-3-Clause', 'upstream licence'],
  ['org.objectweb.asm.', 'OW2 ASM', 'BSD-3-Clause', 'upstream licence'],
  ['org.checkerframework.', 'Checker Framework qualifiers', 'MIT', 'upstream licence'],
  ['org.eclipse.lsp4j.', 'Eclipse LSP4J', 'EPL-2.0 OR BSD-3-Clause', 'upstream licence'],
  ['org.eclipse.xtend.', 'Eclipse Xtend', 'EPL-2.0', 'upstream licence'],
  ['org.eclipse.xtext.', 'Eclipse Xtext', 'EPL-2.0', 'upstream licence'],
  ['org.eclipse.jdt.', 'Eclipse JDT annotations', 'EPL-2.0', 'upstream licence'],
  ['org.apache.', 'Apache Software Foundation libraries', 'Apache-2.0', 'upstream licence'],
  ['org.testng.', 'TestNG', 'Apache-2.0', 'upstream licence'],
  ['org.yaml.snakeyaml.', 'SnakeYAML', 'Apache-2.0', 'upstream licence'],
  ['org.slf4j.', 'SLF4J', 'MIT', 'upstream licence'],
  ['ch.qos.logback.', 'Logback', 'EPL-1.0 OR LGPL-2.1-only', 'upstream licence'],
  ['javax.inject.', 'javax.inject (JSR-330)', 'Apache-2.0', 'upstream licence'],
  ['javax.annotation.', 'JSR-305 annotations (com.google.code.findbugs:jsr305 3.0.2)', 'Apache-2.0', 'licence in the artifact\'s Maven pom'],
  ['org.aopalliance.', 'AOP Alliance', 'LicenseRef-Public-Domain', 'upstream licence'],
];

// Our own classes (the --classes dir).
const OWN_PACKAGES = [['sp.apexdiag.', 'apex-diagnostics (this repository)', 'MIT']];

// The labsjdk src.zip also ships a jdk.graal.compiler module. GraalVM built from the graal
// checkout replaces that module, so these packages resolve to the graal checkout.
const GRAAL_OWNS_PACKAGES = ['jdk.graal.compiler.'];

// Explicit exceptions. Every entry needs a reason. `kind` is a problem kind (see addProblem);
// `match` is a RegExp tested against the problem subject (class name or file path).
const ALLOWLIST = [
  {
    // Compiled JVMCI code is never allowlisted (that kind is gpl-without-classpath-exception-code);
    // engine/src/sp/apexdiag/svm/JvmciSubstitutions.java keeps it out.
    kind: 'gpl-without-classpath-exception-data',
    match: /^jdk:jdk\.internal\.vm\.ci\/jdk\/vm\/ci\/meta\/(DeoptimizationAction|DeoptimizationReason|JavaKind|MetaUtil)\.java$/,
    reason:
      'PENDING COUNSEL REVIEW. JVMCI (GPLv2 only, no Classpath Exception) present as data only, no compiled code: ' +
      'enum constants (names and ordinals) held by Substrate VM runtime code (DeoptHostedSnippets, the reflection ' +
      'and object-layout support), class names and type metadata; none is referenced by this engine\'s own code. ' +
      'Methods that would be compiled in are replaced by MIT substitutions ' +
      '(engine/src/sp/apexdiag/svm/JvmciSubstitutions.java).',
  },
  {
    kind: 'no-license-header',
    match: /^jdk:(java\.base\/sun\/util\/resources\/(CalendarData|CurrencyNames|LocaleNames)|java\.logging\/sun\/util\/logging\/resources\/logging)\.java$/,
    reason:
      'JDK build output: the JDK build generates these ListResourceBundle classes from the matching .properties files ' +
      '(OpenJDK src/<module>/share/classes/...; GPLv2 + Classpath Exception header). src.zip ships only the generated ' +
      'file, which has no header.',
  },
];

// ---------------------------------------------------------------------------------------------
// CLI

const { values: args } = parseArgs({
  options: {
    reports: { type: 'string' },
    js: { type: 'string' },
    wat: { type: 'string' },
    graal: { type: 'string' },
    'graal-gen': { type: 'string' },
    jdk: { type: 'string' },
    jar: { type: 'string' },
    classes: { type: 'string' },
    out: { type: 'string', default: '.' },
  },
});
for (const k of ['reports', 'js', 'graal', 'jdk', 'jar', 'classes']) {
  if (!args[k]) die(`missing --${k}`);
}
args.wat ??= `${args.js}.wat`;
const T0 = Date.now();

function die(msg) {
  console.error(`bom: ${msg}`);
  process.exit(2);
}

function latest(dir, re, optional = false) {
  const hits = fs.readdirSync(dir).filter((f) => re.test(f) && !fs.lstatSync(path.join(dir, f)).isSymbolicLink()).sort();
  if (!hits.length) {
    if (optional) return null;
    die(`no file matching ${re} in ${dir}`);
  }
  return path.join(dir, hits.at(-1));
}

const REPORTS = {
  callTree: latest(args.reports, /^call_tree_methods_.*\.csv$/),
  usedClasses: latest(args.reports, /^used_classes_.*\.txt$/),
  heap: latest(args.reports, /^analysis_heap_histogram_.*\.txt$/),
  objectTree: latest(args.reports, /^object_tree_.*\.txt$/),
  substitutions: latest(args.reports, /^substitutions_.*\.csv$/),
  universe: latest(args.reports, /^universe_analysis_.*\.txt$/, true),
};
if (!fs.existsSync(args.wat)) die(`missing ${args.wat} (Web Image always writes it next to the .js)`);

// ---------------------------------------------------------------------------------------------
// Problems and allowlist

const problems = [];
const allowlisted = [];
function addProblem(kind, subject, detail) {
  const rule = ALLOWLIST.find((a) => a.kind === kind && a.match.test(subject));
  (rule ? allowlisted : problems).push({ kind, subject, detail, ...(rule ? { reason: rule.reason } : {}) });
}

// ---------------------------------------------------------------------------------------------
// 1. Collect the classes in the image.

const PRIMITIVES = new Set(['boolean', 'byte', 'short', 'char', 'int', 'long', 'float', 'double', 'void']);
const classes = new Map(); // name -> { origins: Set, loader }

function addClass(rawName, origin, loader) {
  let name = rawName.trim();
  while (name.endsWith('[]')) name = name.slice(0, -2);
  if (!name || PRIMITIVES.has(name)) return;
  let c = classes.get(name);
  if (!c) classes.set(name, (c = { origins: new Set(), loader: null }));
  c.origins.add(origin);
  if (loader && !c.loader) c.loader = loader;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = null;
  for (const ch of line) {
    if (q) {
      if (ch === q) q = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

async function* lines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const l of rl) yield l;
}

// 1a. Analysis call tree: every reachable method (this includes methods that were inlined).
{
  let header = null;
  for await (const l of lines(REPORTS.callTree)) {
    const f = parseCsvLine(l);
    if (!header) {
      header = f;
      continue;
    }
    addClass(f[header.indexOf('Type')], 'call-tree');
  }
}
// 1b. Class loader of call-tree classes (used to choose between class path and JDK/GraalVM).
for await (const l of lines(REPORTS.usedClasses)) {
  const i = l.lastIndexOf(':');
  if (i > 0) addClass(l.slice(i + 1), 'call-tree', l.slice(0, i));
}
// 1c. Types of objects in the image heap.
for await (const l of lines(REPORTS.heap)) {
  const m = /^\s*\d+\s+(\S.*?)\s*$/.exec(l);
  if (m) addClass(m[1].replace(/\s+/g, ''), 'heap');
}
// 1d. Object tree: static fields and methods whose constants are image heap roots, and the
//     types of all heap objects it expands.
for await (const l of lines(REPORTS.objectTree)) {
  let m = /^\S+ root ([^ :]+):(\S+?)(\(.*?\))?(?::\S+)? value/.exec(l);
  if (m) {
    const member = m[2];
    addClass(member.slice(0, member.lastIndexOf('.')), 'heap-root', m[1]);
    continue;
  }
  m = /── ([\w.$\[\]/]+) (?:id=|id-ref=|toString=)/.exec(l);
  if (m) addClass(m[1], 'heap');
}
// 1e. Substitutions: the code of these GraalVM classes replaces JDK code in the image.
const substitutions = [];
{
  let first = true;
  for await (const l of lines(REPORTS.substitutions)) {
    if (first) {
      first = false;
      continue;
    }
    const [location, category, original, annotated] = parseCsvLine(l);
    if (!annotated) continue;
    const cls = annotated.split('#')[0];
    substitutions.push({ location, category, original, annotated });
    addClass(cls, 'substitution');
  }
}
// 1f. Compiled functions and JS bodies in the final module (ground truth of the emitted code).
// Each function has a comment: a Java method signature for compiled Java code, or a description
// for helpers that the Web Image Wasm backend generates (allocation, field access, heap setup).
const JAVA_METHOD = /^[\w.$/]+\.(?:<init>|<clinit>|[\w$]+)\([^)]*\)\S+$/;
const HELPER_TYPES = [/of type (?:class )?([\w$]+\.[\w.$/]+)/g, /calls to ([\w.$/]+)\.[\w$<>]+\(/g, /for field ([\w.$/]+)\.[\w$]+ of/g];
const watStats = { functions: 0, javaMethods: 0, backendHelpers: 0, jsBodies: 0 };
const watMethods = new Map(); // class -> names of its compiled methods
{
  let prev = '';
  for await (const l of lines(args.wat)) {
    if (l.startsWith('  (func ')) {
      watStats.functions++;
      const m = /^ {2}\(; (.+?) ;\)$/.exec(prev);
      if (!m) addProblem('wat-function-without-name', l.slice(0, 120), 'compiled function has no comment');
      else if (JAVA_METHOD.test(m[1])) {
        watStats.javaMethods++;
        const owner = methodOwner(m[1]);
        addClass(owner, 'wat');
        if (!watMethods.has(owner)) watMethods.set(owner, new Set());
        watMethods.get(owner).add(m[1].slice(owner.length + 1, m[1].indexOf('(')));
      } else {
        watStats.backendHelpers++;
        for (const re of HELPER_TYPES) for (const t of m[1].matchAll(re)) addClass(t[1], 'wat-helper');
      }
    } else if (l.startsWith('  (; User-provided JS code in ')) {
      watStats.jsBodies++;
      addClass(methodOwner(l.slice('  (; User-provided JS code in '.length)), 'wat-jsbody');
    }
    prev = l;
  }
}
function methodOwner(sig) {
  const head = sig.slice(0, sig.indexOf('('));
  return head.slice(0, head.lastIndexOf('.'));
}
// 1g. Optional: full hosted universe (-H:+PrintUniverse; see NOTES.md).
if (REPORTS.universe) {
  for await (const l of lines(REPORTS.universe)) {
    const m = /^\s*\d+ (\S+)/.exec(l);
    if (m) addClass(m[1], 'universe');
  }
}

// ---------------------------------------------------------------------------------------------
// 2. Indexes of where classes can come from.

function sh(cmd, argv, opts = {}) {
  return execFileSync(cmd, argv, { maxBuffer: 1 << 30, encoding: 'utf8', ...opts });
}

// 2a. Our classes dir.
const ownClasses = new Set();
for (const f of fs.readdirSync(args.classes, { recursive: true })) {
  if (f.endsWith('.class')) ownClasses.add(f.slice(0, -6).split(path.sep).join('.'));
}
// 2b. Jorje jar.
const jarClasses = new Set(
  sh('unzip', ['-Z1', args.jar])
    .split('\n')
    .filter((e) => e.endsWith('.class') && !e.startsWith('META-INF/'))
    .map((e) => e.slice(0, -6).replaceAll('/', '.')),
);
// 2c. JDK src.zip: "<module>/<pkg path>/<Top>.java".
const srcZip = path.join(args.jdk, 'lib', 'src.zip');
if (!fs.existsSync(srcZip)) die(`missing ${srcZip}`);
const jdkIndex = new Map(); // "pkg.Top" -> entry
const jdkPkgFiles = new Map(); // "pkg" -> [entry]
for (const e of sh('unzip', ['-Z1', srcZip]).split('\n')) {
  if (!e.endsWith('.java')) continue;
  const parts = e.slice(0, -5).split('/');
  const fq = parts.slice(1).join('.');
  jdkIndex.set(fq, e);
  const pkg = parts.slice(1, -1).join('.');
  if (!jdkPkgFiles.has(pkg)) jdkPkgFiles.set(pkg, []);
  jdkPkgFiles.get(pkg).push(e);
}
// 2d. graal checkout: hand-written sources, generated sources (mx annotation processors), and
//     sources of shaded libraries that mx relocates into dists.
const graalIndex = new Map(); // "pkg.Top" -> [{ file, kind, suite }]
const graalPkgFiles = new Map();
const graalJs = []; // { file, suite }
function indexRoot(root, kind, suite) {
  for (const rel of fs.readdirSync(root, { recursive: true })) {
    const file = path.join(root, rel);
    if (rel.endsWith('.java')) {
      const fq = rel.slice(0, -5).split(path.sep).join('.');
      if (!graalIndex.has(fq)) graalIndex.set(fq, []);
      graalIndex.get(fq).push({ file, kind, suite });
      const pkg = fq.slice(0, fq.lastIndexOf('.'));
      if (!graalPkgFiles.has(pkg)) graalPkgFiles.set(pkg, []);
      graalPkgFiles.get(pkg).push({ file, kind, suite });
    } else if (rel.endsWith('.js') && kind === 'source') graalJs.push({ file, suite });
  }
}
const graalRoot = path.resolve(args.graal);
for (const suite of fs.readdirSync(graalRoot)) {
  const sdir = path.join(graalRoot, suite);
  if (!fs.existsSync(path.join(sdir, `mx.${suite}`))) continue;
  const srcDir = path.join(sdir, 'src');
  if (fs.existsSync(srcDir)) {
    for (const proj of fs.readdirSync(srcDir)) {
      const pdir = path.join(srcDir, proj);
      if (!fs.statSync(pdir).isDirectory()) continue;
      for (const sub of fs.readdirSync(pdir)) {
        const d = path.join(pdir, sub);
        // Project source roots are "src" or "src_*"; JS resources sit in the same tree.
        if (/^src(_|$)/.test(sub) && fs.statSync(d).isDirectory()) indexRoot(d, 'source', suite);
      }
    }
  }
  const mxb = path.join(args['graal-gen'] ? path.resolve(args['graal-gen'], suite) : sdir, 'mxbuild');
  if (!fs.existsSync(mxb)) continue;
  const walk = (d, depth) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const p = path.join(d, ent.name);
      if (ent.name === 'src_gen' || ent.name === 'gen_src') indexRoot(p, 'generated', suite);
      else if (ent.name.endsWith('.src.zip.files')) indexRoot(p, 'dist-source', suite);
      else if (depth < 4 && !['bin', 'classes', 'stripped'].includes(ent.name)) walk(p, depth + 1);
    }
  };
  walk(mxb, 0);
}

// ---------------------------------------------------------------------------------------------
// 3. Licence headers.

const fileText = new Map(); // key -> text
let jdkTmp = null;
function readJdk(entries) {
  const missing = entries.filter((e) => !fileText.has(`jdk:${e}`));
  if (!missing.length) return;
  jdkTmp ??= fs.mkdtempSync(path.join(os.tmpdir(), 'bom-srczip-'));
  for (let i = 0; i < missing.length; i += 400) {
    sh('unzip', ['-q', '-o', srcZip, ...missing.slice(i, i + 400), '-d', jdkTmp]);
  }
  for (const e of missing) fileText.set(`jdk:${e}`, fs.readFileSync(path.join(jdkTmp, e), 'utf8'));
}
function textOf(key) {
  if (!fileText.has(key)) {
    if (key.startsWith('jdk:')) readJdk([key.slice(4)]);
    else fileText.set(key, fs.readFileSync(key.slice('graal:'.length), 'utf8'));
  }
  return fileText.get(key);
}

// Header = text before the first code line (package/import/class for Java, code for JS),
// at most 150 lines.
function headerOf(text) {
  const out = [];
  for (const l of text.split('\n').slice(0, 150)) {
    if (/^\s*(package|import|module)\s/.test(l)) break;
    out.push(l);
  }
  return out.join('\n');
}

function detectLicense(text) {
  const h = headerOf(text);
  const flat = h.replace(/^\s*(\/\/|\/?\*+\/?|#)\s?/gm, '').replace(/\s+/g, ' ');
  const lineWith = (re) => (h.split('\n').find((l) => re.test(l)) ?? '').trim();
  const found = [];
  const ev = [];
  const gpl = /GNU General Public License/i.test(flat);
  const lgpl = /GNU (Lesser|Library) General Public License/i.test(flat);
  const cpe = /"?Classpath"? exception/i.test(flat);
  if (gpl) {
    const v2 = /General Public License,? version 2/i.test(flat);
    found.push(`${v2 ? 'GPL-2.0-only' : 'GPL (version not stated)'}${cpe ? ' WITH Classpath-exception-2.0' : ''}`);
    ev.push(lineWith(/General Public License/i));
    if (cpe) ev.push(lineWith(/Classpath/i));
  }
  if (lgpl) {
    found.push('LGPL');
    ev.push(lineWith(/(Lesser|Library) General Public/i));
  }
  if (/Universal Permissive License/i.test(flat)) {
    found.push('UPL-1.0');
    ev.push(lineWith(/Universal Permissive License/i));
  }
  if (/Apache License,? Version 2\.0/i.test(flat)) {
    found.push('Apache-2.0');
    ev.push(lineWith(/Apache License/i));
  }
  if (/Redistribution and use in source and binary forms/i.test(flat)) {
    found.push(/Neither the name/i.test(flat) ? 'BSD-3-Clause' : 'BSD-2-Clause');
    ev.push(lineWith(/Redistribution and use/i));
  }
  if (/opensource\.org\/licenses\/BSD-3-Clause/i.test(flat) && !/Redistribution and use/i.test(flat)) {
    found.push('BSD-3-Clause');
    ev.push(lineWith(/BSD/));
  }
  if (/Permission is hereby granted, free of charge/i.test(flat)) {
    found.push('MIT');
    ev.push(lineWith(/Permission is hereby granted/i));
  }
  if (/released to the public domain|public domain, as explained at/i.test(flat)) {
    found.push('LicenseRef-Public-Domain');
    ev.push(lineWith(/public domain/i));
  }
  if (/Unicode, Inc|UNICODE LICENSE/i.test(flat)) {
    found.push('Unicode notice');
    ev.push(lineWith(/Unicode/i));
  }
  return {
    license: found.length ? found.join(' + ') : 'NONE',
    gpl,
    classpathException: gpl ? cpe : 'n/a',
    evidence: ev.filter(Boolean),
  };
}

// For a generated graal source, find the generators and annotated sources it names.
function generatorsOf(text) {
  const names = new Set();
  for (const m of text.matchAll(/^\/\/ (?:GENERATORS|Annotation processor|Annotated type|Source): (.+)$/gm)) {
    for (let n of m[1].split(',')) {
      n = n.trim().replace(/\.java$/, '');
      if (n) names.add(n);
    }
  }
  return [...names];
}

// ---------------------------------------------------------------------------------------------
// 4. Map classes to files.

const files = new Map(); // key -> file record
function fileRecord(key, base) {
  let r = files.get(key);
  if (r) return r;
  r = { key, ...base };
  if (base.origin === 'jdk' || base.origin === 'graal') {
    const text = textOf(key);
    Object.assign(r, detectLicense(text));
    if (base.kind === 'generated' && r.license === 'NONE') {
      // mx annotation processor output has no header: take the licence of what generated it.
      r.generatedFrom = [];
      for (const g of generatorsOf(text)) {
        const hit = resolveGraalTop(g) ?? resolveGraalTop(guessFq(g, base.pkg));
        if (hit) {
          const gr = fileRecord(`graal:${hit.file}`, { origin: 'graal', kind: hit.kind, component: `GraalVM CE (${hit.suite})`, pkg: null });
          r.generatedFrom.push(gr.key);
        } else r.generatedFrom.push(`UNRESOLVED:${g}`);
      }
      const gens = r.generatedFrom.filter((k) => files.has(k)).map((k) => files.get(k));
      if (!gens.length || r.generatedFrom.some((k) => k.startsWith('UNRESOLVED:'))) {
        addProblem('generated-source-unmapped', key, `generators: ${generatorsOf(text).join(', ') || 'none named'}`);
      }
      r.license = [...new Set(gens.map((g) => g.license))].join(' | ') || 'NONE';
      r.gpl = gens.some((g) => g.gpl);
      r.classpathException = r.gpl ? gens.every((g) => !g.gpl || g.classpathException === true) : 'n/a';
      r.evidence = ['generated source without header; licence of its generator/annotated source'];
    }
  }
  files.set(key, r);
  return r;
}
// "StackOverflowCheck.Options" (a Source: line) -> "<pkg>.StackOverflowCheck"
function guessFq(name, pkg) {
  const top = name.split('.')[0];
  return pkg ? `${pkg}.${top}` : top;
}
function resolveGraalTop(fq) {
  const c = graalIndex.get(fq);
  if (!c) return null;
  for (const kind of ['source', 'generated', 'dist-source']) {
    const hits = c.filter((x) => x.kind === kind);
    if (hits.length) return { ...hits[0], all: hits };
  }
  return null;
}
// Find a non-public top-level type declared in another file of the same package.
const declCache = new Map();
function findDeclaringFile(pkg, simple, origin) {
  const ck = `${origin}:${pkg}.${simple}`;
  if (declCache.has(ck)) return declCache.get(ck);
  const re = new RegExp(`^(?:[\\w@ ]*\\s)?(?:class|interface|enum|record|@interface)\\s+${simple.replaceAll('$', '\\$')}\\b`, 'm');
  let hit = null;
  if (origin === 'jdk') {
    const entries = jdkPkgFiles.get(pkg) ?? [];
    readJdk(entries);
    hit = entries.find((e) => re.test(fileText.get(`jdk:${e}`)));
  } else {
    hit = (graalPkgFiles.get(pkg) ?? []).find((f) => re.test(textOf(`graal:${f.file}`)));
  }
  declCache.set(ck, hit ?? null);
  return hit ?? null;
}

function componentFromTable(table, name) {
  return table.find(([p]) => name.startsWith(p));
}

const classRecords = [];
for (const [name, info] of [...classes].sort(([a], [b]) => a.localeCompare(b))) {
  const rec = { name, origins: [...info.origins].sort(), loader: info.loader ?? undefined };
  classRecords.push(rec);

  let base = name;
  if (base.includes('/')) {
    rec.hidden = true;
    base = base.slice(0, base.indexOf('/'));
  }
  const dot = base.lastIndexOf('.');
  const pkg = dot < 0 ? '' : base.slice(0, dot);
  const simple = base.slice(dot + 1);

  // JDK dynamic proxies: generated at build time by java.lang.reflect.ProxyGenerator.
  if (simple.startsWith('$Proxy')) {
    rec.generated = 'java.lang.reflect.Proxy class generated by the JDK at image build time';
    const e = jdkIndex.get('java.lang.reflect.ProxyGenerator');
    rec.file = fileRecord(`jdk:${e}`, { origin: 'jdk', kind: 'generator', component: 'OpenJDK class library (labsjdk)' }).key;
    continue;
  }
  if (rec.hidden) {
    rec.generated = /\$\$Lambda$/.test(base)
      ? 'lambda class spun by the JDK; code is the lambda body of the enclosing class'
      : /\$\$TypeSwitch$/.test(base)
        ? 'type switch class spun by java.lang.runtime.SwitchBootstraps for the enclosing class'
        : /\$\$StringConcat$/.test(base)
          ? 'string concatenation class spun by java.lang.invoke.StringConcatFactory'
          : 'hidden class';
  }

  // Candidate top-level names: Outer, Outer$Inner, ... (shortest first).
  const segs = simple.split('$');
  const tops = [];
  for (let i = 1; i <= segs.length; i++) {
    const t = segs.slice(0, i).join('$');
    if (t && !tops.includes(t)) tops.push(t);
  }

  const hits = [];
  // Class files: the class itself, or its top-level class for hidden/lambda classes.
  const fqs = tops.map((t) => (pkg ? `${pkg}.${t}` : t));
  const ownHit = [base, ...fqs].find((n) => ownClasses.has(n));
  const jarHit = [base, ...fqs].find((n) => jarClasses.has(n));
  if (ownHit) {
    const c = componentFromTable(OWN_PACKAGES, base);
    hits.push({
      origin: 'own',
      key: `classes:${ownHit.replaceAll('.', '/')}.class`,
      base: { origin: 'own', kind: 'class', component: c?.[1] ?? 'UNKNOWN', license: c?.[2] ?? 'UNKNOWN', classpathException: 'n/a', evidence: ['package table OWN_PACKAGES'] },
      known: !!c,
    });
  }
  if (jarHit) {
    const c = componentFromTable(JAR_PACKAGES, base);
    hits.push({
      origin: 'jar',
      key: `jar:${path.basename(args.jar)}!/${jarHit.replaceAll('.', '/')}.class`,
      base: {
        origin: 'jar',
        kind: 'class',
        component: c?.[1] ?? 'UNKNOWN',
        license: c?.[2] ?? 'UNKNOWN',
        classpathException: 'n/a',
        evidence: c ? [`package table JAR_PACKAGES: ${c[0]}* (${c[3]})`] : [],
      },
      known: !!c,
    });
  }
  const graalOwned = GRAAL_OWNS_PACKAGES.some((p) => `${pkg}.`.startsWith(p));
  for (const t of tops) {
    const fq = pkg ? `${pkg}.${t}` : t;
    if (!graalOwned && jdkIndex.has(fq)) {
      hits.push({ origin: 'jdk', key: `jdk:${jdkIndex.get(fq)}`, base: { origin: 'jdk', kind: 'source', component: 'OpenJDK class library (labsjdk)' } });
      break;
    }
    const g = resolveGraalTop(fq);
    if (g) {
      hits.push({ origin: 'graal', key: `graal:${g.file}`, base: { origin: 'graal', kind: g.kind, component: componentOfGraal(g), pkg }, alternatives: g.all.slice(1).map((x) => `graal:${x.file}`) });
      break;
    }
  }
  // Fallback: secondary top-level type in another file of the package.
  if (!hits.some((h) => h.origin === 'jdk' || h.origin === 'graal') && !hits.length) {
    const e = !graalOwned && findDeclaringFile(pkg, tops[0], 'jdk');
    if (e) hits.push({ origin: 'jdk', key: `jdk:${e}`, base: { origin: 'jdk', kind: 'source', component: 'OpenJDK class library (labsjdk)' }, note: `declared in ${path.basename(e)}` });
    else {
      const g = findDeclaringFile(pkg, tops[0], 'graal');
      if (g) hits.push({ origin: 'graal', key: `graal:${g.file}`, base: { origin: 'graal', kind: g.kind, component: componentOfGraal(g), pkg }, note: `declared in ${path.basename(g.file)}` });
    }
  }

  let chosen = hits;
  if (hits.length > 1) {
    // The class loader decides: the image class loader serves --class-path; everything else is
    // JDK or GraalVM (module path).
    const cp = info.loader?.includes('NativeImageClassLoader');
    const pref = cp ? ['own', 'jar'] : ['jdk', 'graal'];
    const p = hits.filter((h) => pref.includes(h.origin));
    if (p.length >= 1) chosen = [p[0]];
    rec.otherCandidates = hits.filter((h) => h !== chosen[0]).map((h) => h.key);
  }
  if (!chosen.length) {
    rec.file = null;
    const pkgKnown = componentFromTable(JAR_PACKAGES, base) || componentFromTable(OWN_PACKAGES, base);
    addProblem(
      'unmapped-class',
      name,
      pkgKnown ? `package is in a table but class not found in jar/classes dir` : `no source in JDK src.zip or graal checkout, not in jar or classes dir`,
    );
    continue;
  }
  const h = chosen[0];
  if (h.known === false) addProblem('unknown-package', name, `${h.origin} class with no entry in the package table`);
  if (h.note) rec.note = h.note;
  rec.file = fileRecord(h.key, h.base).key;
  if (h.alternatives?.length) {
    // Same class in several graal projects (e.g. per-JDK variants): check all of them.
    rec.alternativeFiles = h.alternatives;
    for (const a of h.alternatives) fileRecord(a, h.base);
  }
}

function componentOfGraal(g) {
  if (g.kind === 'dist-source') {
    const dist = g.file.split(path.sep).find((s) => s.endsWith('.src.zip.files'));
    return `GraalVM CE (${g.suite}) relocated third-party sources: ${dist.replace('.src.zip.files', '')}`;
  }
  return `GraalVM CE (${g.suite})`;
}

// ---------------------------------------------------------------------------------------------
// 5. JS runtime files copied into apexdiag.js.

const jsText = fs.readFileSync(args.js, 'utf8').replace(/\r\n/g, '\n');
const norm = (s) => s.replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim();
const jsNorm = norm(jsText);
const covered = new Uint8Array(jsNorm.length);
const jsFiles = [];
for (const { file, suite } of graalJs) {
  const body = norm(fs.readFileSync(file, 'utf8'));
  if (body.length < 40) continue;
  let at = jsNorm.indexOf(body);
  let match = 'exact';
  if (at < 0) {
    // Transformed copies: count the file's distinctive lines that appear in apexdiag.js.
    const ls = [...new Set(body.split('\n').map((l) => l.trim()).filter((l) => l.length > 30 && !l.startsWith('*') && !l.startsWith('/*')))];
    if (ls.length < 5) continue;
    const hit = ls.filter((l) => jsNorm.includes(l)).length;
    if (hit / ls.length < 0.8) continue;
    match = `partial (${hit}/${ls.length} distinctive lines)`;
  } else {
    while (at >= 0) {
      covered.fill(1, at, at + body.length);
      at = jsNorm.indexOf(body, at + 1);
    }
  }
  const key = `graal:${file}`;
  fileRecord(key, { origin: 'graal', kind: 'js-runtime', component: `GraalVM CE (${suite}) Web Image JS runtime` });
  jsFiles.push({ file: key, match });
}
// Licence text in apexdiag.js that no mapped JS file explains is a problem.
const uncovered = [];
{
  let start = -1;
  for (let i = 0; i <= covered.length; i++) {
    if (i < covered.length && !covered[i]) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      const seg = jsNorm.slice(start, i);
      if (seg.trim()) uncovered.push(seg);
      start = -1;
    }
  }
}
const uncoveredChars = uncovered.reduce((n, s) => n + s.length, 0);
for (const seg of uncovered) {
  const m = /Copyright|License|Licensed under|SPDX/i.exec(seg);
  if (m) addProblem('js-unmapped-license-text', seg.slice(Math.max(0, m.index - 60), m.index + 120).replace(/\s+/g, ' '), 'licence text in apexdiag.js not covered by a mapped JS file');
}

// ---------------------------------------------------------------------------------------------
// 6. Checks.

const ownSubstitutes = new Set(
  substitutions.filter((x) => OWN_PACKAGES.some(([p]) => x.annotated.startsWith(p))).map((x) => x.original),
);
const usersOf = new Map(); // file key -> ["Class (origins)"]
for (const c of classRecords) {
  if (!c.file) continue;
  if (!usersOf.has(c.file)) usersOf.set(c.file, []);
  usersOf.get(c.file).push(`${c.name} (${c.origins.join(',')})`);
}
for (const r of files.values()) {
  const side = r.origin === 'jdk' || r.origin === 'graal';
  if (!side) continue;
  if (r.gpl && r.classpathException !== true) {
    // Compiled code from the file fails the build, unless our own substitution replaced it
    // (engine/src/sp/apexdiag/svm). Without code, the file is in the image only as data: enum
    // constants, type names and type-check metadata. That is a separate, allowlistable kind.
    const code = [];
    for (const c of classRecords.filter((c) => c.file === r.key)) {
      for (const m of watMethods.get(c.name) ?? []) if (!ownSubstitutes.has(`${c.name}#${m}`)) code.push(`${c.name}.${m}`);
    }
    const header = `header "${r.evidence.join(' ')}" has no Classpath exception`;
    const users = (usersOf.get(r.key) ?? []).join('; ');
    if (code.length) addProblem('gpl-without-classpath-exception-code', r.key, `${header}; compiled code: ${code.join(', ')}; in image as: ${users}`);
    else addProblem('gpl-without-classpath-exception-data', r.key, `${header}; no compiled code (substituted or none); in image as: ${users}`);
  }
  if (r.license === 'NONE') addProblem('no-license-header', r.key, `${r.kind} file without a recognised licence header`);
}
if (jdkTmp) fs.rmSync(jdkTmp, { recursive: true, force: true });

// ---------------------------------------------------------------------------------------------
// 7. Output.

const sha256 = (f) => (fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null);
const tryRead = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};
const jdkRelease = tryRead(path.join(args.jdk, 'release'));
let graalCommit = null;
try {
  graalCommit = sh('git', ['-C', graalRoot, 'rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {}

const shortKey = (k) => (k?.startsWith('graal:') ? `graal:${path.relative(graalRoot, k.slice(6))}` : k);
const fileList = [...files.values()]
  .map((r) => ({
    file: shortKey(r.key),
    component: r.component,
    kind: r.kind,
    license: r.license,
    classpathException: r.classpathException,
    evidence: r.evidence,
    ...(r.generatedFrom ? { generatedFrom: r.generatedFrom.map(shortKey) } : {}),
  }))
  .sort((a, b) => a.file.localeCompare(b.file));
const fileByKey = new Map([...files.values()].map((r) => [r.key, r]));

const perComponent = new Map();
for (const c of classRecords) {
  const r = c.file ? fileByKey.get(c.file) : null;
  const k = `${r?.component ?? 'UNMAPPED'}\t${r?.license ?? '-'}`;
  const e = perComponent.get(k) ?? { classes: 0, files: new Set() };
  e.classes++;
  if (r) e.files.add(r.key);
  perComponent.set(k, e);
}
const gplFiles = fileList.filter((f) => f.license.includes('GPL') && !f.license.startsWith('LGPL'));
const summary = {
  classes: classRecords.length,
  files: fileList.length,
  jsRuntimeFiles: jsFiles.length,
  gplFiles: gplFiles.length,
  gplFilesWithClasspathException: gplFiles.filter((f) => f.classpathException === true).length,
  problems: problems.length,
  allowlisted: allowlisted.length,
  components: [...perComponent].map(([k, v]) => {
    const [component, license] = k.split('\t');
    return { component, license, classes: v.classes, files: v.files.size };
  }).sort((a, b) => b.classes - a.classes),
};

const bom = {
  generatedBy: 'bom.mjs',
  generatedAt: new Date().toISOString(),
  inputs: {
    apexdiagJs: { path: path.basename(args.js), sha256: sha256(args.js) },
    apexdiagWasm: { path: `${path.basename(args.js)}.wasm`, sha256: sha256(`${args.js}.wasm`) },
    jorjeJar: { path: path.basename(args.jar), sha256: sha256(args.jar) },
    graalCommit,
    jdkRelease: jdkRelease ? Object.fromEntries(jdkRelease.split('\n').filter((l) => l.includes('=')).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]).filter(([k]) => /^(JAVA_VERSION|JAVA_RUNTIME_VERSION|IMPLEMENTOR|IMPLEMENTOR_VERSION|SOURCE)$/.test(k))) : null,
    reports: Object.fromEntries(Object.entries(REPORTS).map(([k, v]) => [k, v && path.basename(v)])),
    wat: { path: path.basename(args.wat), ...watStats },
  },
  summary,
  problems,
  allowlisted,
  jsRuntime: { files: jsFiles.map((j) => ({ ...j, file: shortKey(j.file) })), generatedGlueChars: uncoveredChars, totalChars: jsNorm.length },
  substitutions: substitutions.length,
  files: fileList,
  classes: classRecords.map((c) => ({ ...c, file: shortKey(c.file), ...(c.alternativeFiles ? { alternativeFiles: c.alternativeFiles.map(shortKey) } : {}), ...(c.otherCandidates ? { otherCandidates: c.otherCandidates.map(shortKey) } : {}) })),
};
fs.mkdirSync(args.out, { recursive: true });
fs.writeFileSync(path.join(args.out, 'bom.json'), `${JSON.stringify(bom, null, 1)}\n`);

const md = [];
md.push('# apexdiag Web Image bill of materials', '');
md.push(`Generated ${bom.generatedAt} by bom.mjs. apexdiag.js sha256 \`${bom.inputs.apexdiagJs.sha256}\`, apexdiag.js.wasm sha256 \`${bom.inputs.apexdiagWasm.sha256 ?? 'n/a'}\`.`);
md.push(`GraalVM commit \`${graalCommit ?? 'unknown'}\`; JDK ${bom.inputs.jdkRelease?.JAVA_RUNTIME_VERSION ?? 'unknown'}.`, '');
md.push(`- Classes in the image: ${summary.classes} (call tree, image heap, substitutions, compiled Wasm functions${REPORTS.universe ? ', hosted universe' : ''})`);
md.push(`- Source files and archive entries: ${summary.files}`);
md.push(`- Web Image JS runtime files in apexdiag.js: ${summary.jsRuntimeFiles}; generated glue not from a file: ${uncoveredChars} of ${jsNorm.length} chars`);
md.push(`- GPL files: ${summary.gplFiles}, with Classpath Exception: ${summary.gplFilesWithClasspathException}`);
md.push(`- Problems: ${summary.problems}; allowlisted: ${summary.allowlisted}`, '');
const pending = allowlisted.filter((p) => p.reason.startsWith('PENDING COUNSEL'));
if (pending.length) {
  md.push('## Pending counsel review', '');
  md.push('GPL files without the Classpath Exception that are in the image as data only (no compiled code). The build allows them until counsel decides; compiled code from such files always fails the build.', '');
  for (const p of pending) md.push(`- \`${shortKey(p.subject)}\`: ${p.detail}`);
  md.push('');
}
md.push('## Components', '', '| Component | Licence | Classes | Files |', '|---|---|---:|---:|');
for (const c of summary.components) md.push(`| ${c.component} | ${c.license} | ${c.classes} | ${c.files} |`);
md.push('', '## Problems', '');
if (!problems.length) md.push('None.');
for (const p of problems) md.push(`- **${p.kind}** \`${shortKey(p.subject)}\`: ${p.detail}`);
if (allowlisted.length) {
  md.push('', '## Allowlisted', '');
  for (const p of allowlisted) md.push(`- ${p.kind} \`${shortKey(p.subject)}\`: ${p.reason}`);
}
md.push('', '## JS runtime files', '');
for (const j of jsFiles) md.push(`- \`${shortKey(j.file)}\` (${j.match}): ${fileByKey.get(j.file).license}`);
md.push('', '## GPL files', '', '| File | Licence | Classpath Exception |', '|---|---|---|');
for (const f of gplFiles) md.push(`| \`${f.file}\` | ${f.license} | ${f.classpathException} |`);
fs.writeFileSync(path.join(args.out, 'bom.md'), `${md.join('\n')}\n`);

console.log(
  `bom: ${summary.classes} classes, ${summary.files} files, ${summary.jsRuntimeFiles} JS runtime files; ` +
    `GPL ${summary.gplFiles} (with CPE ${summary.gplFilesWithClasspathException}); problems ${problems.length}, allowlisted ${allowlisted.length}; ${((Date.now() - T0) / 1000).toFixed(1)}s`,
);
const byKind = Object.groupBy(problems, (p) => p.kind);
for (const [k, v] of Object.entries(byKind)) {
  console.log(`  ${k}: ${v.length}`);
  for (const p of v.slice(0, 5)) console.log(`    ${shortKey(p.subject)}`);
}
process.exit(problems.length ? 1 : 0);
