// Builds the engine inputs for an SFDX source project, the way an org holding that project would
// answer them: standard SObjects from the hand-written schema file, custom objects and fields from
// the project's XML, classes, labels, pages and flows from the project's files.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.sfdx', '.sf', '.github']);

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out);
    } else out.push(join(dir, e.name));
  }
  return out;
}

const tag = (x, t) => x.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1];

/** Parses the compact SObject file: blocks that start with "S|", "#" comments, blank lines. */
export function parseSchemaFile(text) {
  const objects = new Map();
  let current = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('S|')) {
      current = [line];
      objects.set(line.split('|')[1].toLowerCase(), current);
    } else if (current) current.push(line);
    else throw new Error(`schema line outside an object: ${line}`);
  }
  return objects;
}

// Field XML type -> describe type (the compact format takes describe types).
const TYPES = {
  Checkbox: 'boolean', Number: 'double', Currency: 'currency', Percent: 'percent', Date: 'date',
  DateTime: 'datetime', Time: 'time', Lookup: 'reference', MasterDetail: 'reference',
  MetadataRelationship: 'reference', ExternalLookup: 'reference', IndirectLookup: 'reference',
  Hierarchy: 'reference', Location: 'location', Summary: 'double', LongTextArea: 'textarea',
  TextArea: 'textarea', Html: 'textarea', Picklist: 'picklist', MultiselectPicklist: 'multipicklist',
};

// Fields every custom object of a kind has, beyond the project's own (public platform docs).
const SYSTEM =
  'F|Id|id\nF|IsDeleted|boolean\nF|CreatedDate|datetime\nR|CreatedById|reference|CreatedBy|User\n' +
  'F|LastModifiedDate|datetime\nR|LastModifiedById|reference|LastModifiedBy|User\nF|SystemModstamp|datetime';
const BASE = {
  custom: `${SYSTEM}\nF|Name|string\nR|OwnerId|reference|Owner|User,Group\nF|LastViewedDate|datetime\nF|LastReferencedDate|datetime`,
  list: `${SYSTEM}\nF|Name|string\nR|SetupOwnerId|reference|SetupOwner|Organization,Profile,User`,
  mdt: 'F|Id|id\nF|DeveloperName|string\nF|MasterLabel|string\nF|Label|string\nF|QualifiedApiName|string\nF|NamespacePrefix|string\nF|Language|picklist\nF|SystemModstamp|datetime',
  event: 'F|ReplayId|string\nF|CreatedDate|datetime\nR|CreatedById|reference|CreatedBy|User\nF|EventUuid|string',
  big: 'F|Id|id\nF|CreatedDate|datetime\nR|CreatedById|reference|CreatedBy|User\nF|SystemModstamp|datetime',
};
/**
 * Reads a project. Returns
 *   sobjects: Map lower name -> compact definition
 *   classes:  Map lower name -> source (every class in the project)
 *   files:    [{ name, path, kind, source, apiVersion }] (classes and triggers to check)
 *   labels, pages, flows: sets in the engine's key format
 */
export function loadProject(root, standardSchemaText) {
  const all = walk(root).map((f) => relative(root, f).split('\\').join('/'));
  const read = (f) => readFileSync(join(root, f), 'utf8');
  const standard = parseSchemaFile(standardSchemaText);

  const objects = new Map();
  const obj = (name) => {
    const k = name.toLowerCase();
    if (!objects.has(k)) objects.set(k, { name, kind: null, lines: new Map(), children: [] });
    return objects.get(k);
  };
  function addField(objName, x) {
    const name = tag(x, 'fullName');
    if (!name) return;
    const t = tag(x, 'type') ?? 'Text';
    let type = TYPES[t] ?? 'string';
    if (t === 'Summary' && /min|max/i.test(tag(x, 'summaryOperation') ?? '')) type = 'anyType';
    const o = obj(objName);
    if (type === 'reference') {
      const target = tag(x, 'referenceTo') ?? (t === 'Hierarchy' ? 'User' : null);
      // <relationshipName> names the child relationship on the parent; the lookup itself is
      // reached through the field name with __r.
      const rel = tag(x, 'relationshipName');
      o.lines.set(name.toLowerCase(), `R|${name}|reference|${name.replace(/__c$/i, '__r')}|${target ?? ''}`);
      if (target && rel) obj(target).children.push(`C|${rel}__r|${objName}`);
    } else {
      o.lines.set(name.toLowerCase(), `F|${name}|${type}`);
    }
  }
  for (const f of all) {
    let m;
    if ((m = f.match(/objects\/([^/]+)\/fields\/[^/]+\.field-meta\.xml$/))) addField(m[1], read(f));
    else if ((m = f.match(/objects\/([^/]+)\/\1\.object-meta\.xml$/))) {
      obj(m[1]).kind = tag(read(f), 'customSettingsType') ? 'list' : 'object';
    }
  }

  const sobjects = new Map();
  for (const [k, lines] of standard) sobjects.set(k, lines.join('\n'));
  for (const o of objects.values()) {
    const n = o.name;
    const key = n.toLowerCase();
    if (!/__(c|mdt|e|b)$/i.test(n)) {
      // A standard object: the hand-written definition plus what the project adds.
      const base = standard.get(key);
      // Only a child relationship from a project lookup (EntityDefinition): nothing to add.
      if (!base && o.lines.size === 0) continue;
      if (!base) throw new Error(`project extends standard object ${n}, which the schema file lacks`);
      const have = new Set(base.slice(1).map((l) => `${l[0]}:${l.split('|')[1].toLowerCase()}`));
      const extra = [...o.lines.values(), ...o.children].filter((l) => !have.has(`${l[0]}:${l.split('|')[1].toLowerCase()}`));
      sobjects.set(key, [...base, ...extra].join('\n'));
      continue;
    }
    const kind = /__mdt$/i.test(n) ? 'mdt' : /__e$/i.test(n) ? 'event' : /__b$/i.test(n) ? 'big' : o.kind === 'list' ? 'list' : 'custom';
    const lines = new Map(BASE[kind].split('\n').map((l) => [l.split('|')[1].toLowerCase(), l]));
    for (const [k, l] of o.lines) lines.set(k, l);
    sobjects.set(key, [`S|${n}|${kind}`, ...lines.values(), ...o.children].join('\n'));
  }

  const classes = new Map();
  const files = [];
  for (const f of all.sort()) {
    const m = f.match(/([^/]+)\.(cls|trigger)$/);
    if (!m) continue;
    const source = read(f);
    if (m[2] === 'cls') {
      if (classes.has(m[1].toLowerCase())) throw new Error(`duplicate class ${m[1]}`);
      classes.set(m[1].toLowerCase(), source);
    }
    const meta = all.includes(`${f}-meta.xml`) ? tag(read(`${f}-meta.xml`), 'apiVersion') : null;
    files.push({ name: `${m[1]}.${m[2]}`, path: f, kind: m[2] === 'cls' ? 'class' : 'trigger', source, apiVersion: meta ? Number(meta) : 0 });
  }

  const labels = all
    .filter((f) => /\.labels(-meta\.xml)?$/.test(f))
    .flatMap((f) => read(f).split('<labels>').slice(1).map((x) => `.${(tag(x, 'fullName') ?? '').toLowerCase()}`));
  const named = (re) => all.map((f) => f.match(re)?.[1]?.toLowerCase()).filter(Boolean);
  return {
    sobjects,
    classes,
    files,
    labels: new Set(labels),
    pages: new Set(named(/([^/]+)\.page$/)),
    flows: new Set(named(/([^/]+)\.flow(-meta\.xml)?$/).map((n) => `.${n}`)),
    namespaces: new Set(),
  };
}

/**
 * The client side of a project: answers each engine request as the extension's org inputs would.
 * env: { sobjects, classes: Map lower key -> value; labels, pages, flows, namespaces: Set;
 * fail?: Set of "kind:key" requests whose fetch fails }. log(kind, key) sees every request.
 */
export function projectFetcher(env, log) {
  return (kind, key) => {
    log?.(kind, key);
    // A failed fetch: the request stays unanswered, as in the extension's client.
    if (env.fail?.has(`${kind}:${key}`)) return undefined;
    switch (kind) {
      case 'sobject':
        return env.sobjects.get(key) ?? null;
      case 'class':
        return env.classes.get(key) ?? null;
      case 'set':
        return [...(env[key] ?? [])].join('\n');
      default:
        return null;
    }
  };
}
