// Deterministic error injection for the recall check: at most one mutant per kind per file, each a
// single-line edit that must not compile. Kinds:
//   variable  a later use of a local declared "Type name =" gets a suffix
//   method    a ".name(" call gets a suffix
//   field     ".Name", ".Id", ".X__c" ... on a lower-case receiver gets a suffix
//   type      "Integer|Decimal|Boolean|Date|Double|Long x = <expr>;" becomes "... = 'zq';"
//   return    the only return of a non-void method (its last statement) is removed; the error
//             belongs to the method's declaration line, which is the expected line
// The choice among candidates uses a generator seeded by the file name, so a file's mutants do
// not change when other files are added or removed.

const SUFFIX = 'Zq';
const KEYWORDS = new Set(
  'if else for while do return new this super null true false void class static public private protected global final override virtual abstract with without sharing insert update delete upsert undelete merge try catch finally throw break continue instanceof switch when trigger on before after select from where and or not in like limit order by group having transient testmethod system'.split(' '),
);
// Lines safe to edit: code only, no strings, comments or annotations.
const baseCodeLine = (l) => !/['"]|\/\/|\/\*|^\s*\*|@/.test(l) && l.trim().length > 0;

function seeded(name) {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  let state = h & 0x7fffffff;
  const rand = (n) => (state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff) % n;
  return (a) => a[rand(a.length)];
}

/** Returns [{ kind, line (1-based expected line), index (0-based edited line), text (new line) }]. */
export function mutantsOf(name, src) {
  const pick = seeded(name);
  const lines = src.split('\n');
  // Lines inside block comments are not code.
  const inComment = [];
  let open = false;
  for (const l of lines) {
    const starts = open;
    if (l.includes('/*')) open = !l.slice(l.lastIndexOf('/*')).includes('*/');
    else if (open && l.includes('*/')) open = false;
    inComment.push(starts || l.includes('/*') || l.includes('*/'));
  }
  const codeLine = (i) => !inComment[i] && baseCodeLine(lines[i]);
  const found = [];
  const add = (kind, candidates) => {
    if (candidates.length) {
      const [index, text, line = index + 1] = pick(candidates);
      found.push({ kind, line, index, text });
    }
  };

  const decls = [];
  lines.forEach((l, i) => {
    const m = l.match(/^\s+(?:final\s+)?[A-Z][\w.<>, ]*\s+([a-z]\w*)\s*=/);
    if (m && codeLine(i) && !KEYWORDS.has(m[1].toLowerCase())) decls.push([i, m[1]]);
  });
  const uses = [];
  for (const [d, name] of decls) {
    for (let i = d + 1; i < Math.min(lines.length, d + 25); i++) {
      if (/^\s*}\s*$/.test(lines[i]) && /^\s{0,4}}/.test(lines[i])) break;
      const re = new RegExp(`(?<![\\w.])${name}(?![\\w(])`);
      if (codeLine(i) && re.test(lines[i]) && !new RegExp(`\\b[A-Z][\\w.<>, ]*\\s+${name}\\b`).test(lines[i])) {
        uses.push([i, lines[i].replace(re, name + SUFFIX)]);
        break;
      }
    }
  }
  add('variable', uses);

  const calls = [];
  lines.forEach((l, i) => {
    if (!codeLine(i)) return;
    const m = [...l.matchAll(/\.([a-zA-Z]\w*)\(/g)];
    if (m.length) {
      const c = pick(m);
      calls.push([i, l.slice(0, c.index + 1) + c[1] + SUFFIX + l.slice(c.index + 1 + c[1].length)]);
    }
  });
  add('method', calls);

  const fields = [];
  lines.forEach((l, i) => {
    if (!codeLine(i)) return;
    const m = [...l.matchAll(/\b[a-z]\w*\.([A-Z]\w*__c|Name|Id|OwnerId|CreatedDate)\b(?!\s*\()/g)];
    if (m.length) {
      const c = pick(m);
      const at = c.index + c[0].length;
      fields.push([i, l.slice(0, at) + SUFFIX + l.slice(at)]);
    }
  });
  add('field', fields);

  const types = [];
  lines.forEach((l, i) => {
    const m = l.match(/^(\s+(?:Integer|Decimal|Boolean|Date|Double|Long)\s+[a-z]\w*\s*=\s*)([^;]+);\s*$/);
    if (m && codeLine(i)) types.push([i, `${m[1]}'zq';`]);
  });
  add('type', types);

  const returns = [];
  lines.forEach((l, i) => {
    const m = l.match(/^\s+(?:(?:public|private|protected|global|static|override|virtual|testMethod)\s+)+(?!void\b)([A-Z][\w.<>, ]*)\s+\w+\s*\([^)]*\)\s*\{\s*$/i);
    if (!m || !codeLine(i)) return;
    let depth = 1;
    let j = i + 1;
    let count = 0;
    let last = -1;
    for (; j < lines.length && depth > 0; j++) {
      depth += (lines[j].match(/\{/g) ?? []).length - (lines[j].match(/\}/g) ?? []).length;
      if (/\breturn\b/.test(lines[j])) {
        count++;
        last = j;
      }
    }
    const closing = j - 1;
    if (count === 1 && /^\s+return\b[^;]*;\s*$/.test(lines[last]) && codeLine(last) && lines.slice(last + 1, closing).every((x) => !x.trim()) && /^\s*}\s*$/.test(lines[closing])) {
      returns.push([last, '', i + 1]);
    }
  });
  add('return', returns);
  return found;
}

export function applyMutant(src, m) {
  const lines = src.split('\n');
  lines[m.index] = m.text;
  return lines.join('\n');
}
