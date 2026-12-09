# apex-diagnostics-wasm

Apex compile errors in the browser, without a JVM or a language server. This repository builds Salesforce's Apex compiler front end (Jorje, from the `salesforcedx-vscode-apex` language server jar) to WebAssembly with GraalVM Community Web Image, and publishes the result as versioned GitHub Release assets.

It exists so that the closed-source SalesPros browser extension can ship the engine while meeting the open-source terms of what is inside it: the engine embeds the GraalVM Community runtime and the OpenJDK class library, which are under GPLv2 with the Classpath Exception. This repository makes the build public and reproducible, and attaches the corresponding source and a bill of materials to every release.

Not affiliated with or endorsed by Salesforce, Inc. or Oracle Corporation.

## Release assets

Each release `vX.Y.Z` has these assets, at `https://github.com/salespros-tools/apex-diagnostics-wasm/releases/download/<tag>/<asset>`:

| Asset | What |
| --- | --- |
| `apexdiag.wasm` | The engine (about 27 MB; 5 MB gzip) |
| `apexdiag.mjs` | ES module that starts the engine (Web Image's JavaScript runtime) |
| `stdlib.json` | Apex standard library stubs the engine asks for (about 3.3 MB) |
| `SHA256SUMS` | SHA-256 of every other asset |
| `bom.json`, `bom.md` | Bill of materials: every class in the image, its source file and licence |
| `THIRD_PARTY_NOTICES.txt` | Licence texts and notices to ship with the engine |
| `source-*.tar.gz` | Exact sources of GraalVM, labs-openjdk, mx and this repository used for the build |

Assets are immutable. A published tag is never rebuilt or re-uploaded; a fix gets a new tag. The three engine files and their names form the stable contract.

### Consume a release

Pin the tag and the SHA-256 of each file, download at build time, and verify before use:

```json
{
  "repository": "salespros-tools/apex-diagnostics-wasm",
  "tag": "v0.1.0",
  "files": {
    "apexdiag.mjs": "<sha256>",
    "apexdiag.wasm": "<sha256>",
    "stdlib.json": "<sha256>"
  }
}
```

```sh
curl -fsSLO https://github.com/salespros-tools/apex-diagnostics-wasm/releases/download/v0.1.0/apexdiag.wasm
echo "<sha256>  apexdiag.wasm" | sha256sum -c -
```

Ship `THIRD_PARTY_NOTICES.txt` with the engine files (see [Licences](#licences)).

## API

The engine is synchronous and single-threaded: run it in a worker. The host defines two globals, `__spApexDiagHost` and `__spApexDiagReady`, then starts the module:

```js
const ready = new Promise((resolve) => { globalThis.__spApexDiagReady = resolve; });
globalThis.__spApexDiagHost = (kind, key) => lookup(kind, key); // string | null
const { startApexDiagnostics } = await import(new URL('apexdiag.mjs', base).href);
await startApexDiagnostics(new URL('apexdiag.wasm', base).href);
const call = await ready; // (request: string) => string
```

In Node, also set `globalThis.require = createRequire(import.meta.url)`; the runtime then reads the `.wasm` from a file path.

### Requests

A request is one string with fields separated by U+0001:

- `check␁<kind>␁<apiVersion>␁<source>`: compiles one document. `kind` is `class`, `trigger` or `anon` (anonymous Apex). `apiVersion` is the document's saved API version, for example `58` or `58.0`, or empty for the newest; older versions accept code the newest rejects. Returns the diagnostics, one per line: `start\tend\tline\tcolumn\tmessage`. `start` and `end` are UTF-16 offsets into `source` (end exclusive), or `-1` when Jorje gives only a line and column; `line` and `column` are 1-based. An empty string means no errors. Lines whose message starts with `INTERNAL ` are engine failures, not diagnostics.
- `reset`: forgets every cached type (another org, or changed metadata). Returns an empty string.

### Lookups

While it compiles, the engine asks the host for everything outside the document through `__spApexDiagHost(kind, key)`. Keys are lower case. Return `null` when the thing does not exist, or the string `"\u0001pending"` when the host does not have it yet: the engine treats it as absent for this check and does not remember it, so the host can fetch it and run the check again.

| Kind | Key | Answer |
| --- | --- | --- |
| `stdlib` | `system.math` | Stub source of a standard-library type: `stdlib.json` `types[key]` |
| `stdlibns` | `system` | Spelling of a standard-library namespace: `stdlib.json` `namespaces[key]` |
| `class` | `foo`, `ns.foo` | Apex source of an org class (full body, or a declaration stub for package classes) |
| `sobject` | `account` | SObject definition, compact format below |
| `label` | `ns.name`, `.name` | Any string when the custom label exists |
| `page` | `name`, `ns__name` | Any string when the Visualforce page exists |
| `flow` | `ns.name`, `.name` | Any string when the flow exists |
| `namespace` | `ns` | Any string when `ns` is an installed package namespace |
| `namespaces` | empty | All installed package namespaces, one per line |

SObject definition, one item per line:

```text
S|Account|standard                       kind: standard custom list hierarchy mdt event big external
F|Name|string                            field and its describe type
R|OwnerId|reference|Owner|User,Group     lookup: relationship name and target objects
C|Contacts|Contact                       child relationship and child object
```

`stdlib.json` is `{ "namespaces": { "system": "System", ... }, "types": { "system.math": "<stub source>", ... } }`.

The SalesPros extension drives this protocol from a worker (`engine-session.ts`); `test/` here does the same in Node and is a working example.

### Requirements

WebAssembly GC and exception handling with `exnref`: Chrome and Edge 137 or later, Node 24 or later. In an extension, the manifest needs `'wasm-unsafe-eval'` in `content_security_policy.extension_pages`. Firefox and Safari are not tested.

## Licences

Not legal advice. In plain words:

- **This repository's own code** (the Java layer in `engine/`, the scripts, the standard-library patches and tests) is MIT. See `LICENSE`.
- **Jorje**, Salesforce's compiler, comes from `apex-jorje-lsp.jar`, which Salesforce checks in to its BSD-3-Clause `salesforcedx-vscode` repository. The jar has no licence file of its own; the notices use that repository's BSD-3-Clause licence. The jar also contains Guava and the JSR-305 annotations (Apache-2.0), the ANTLR 3 runtime and ASM (BSD-3-Clause), and Checker Framework qualifiers (MIT); the BOM lists which of their classes reach the image. The build downloads the jar from Salesforce's repository by a pinned URL and SHA-256; it is not stored here.
- **Standard-library stubs** in `stdlib.json` come from the jar and from Salesforce's apex-language-support (BSD-3-Clause), plus our patches.
- **GraalVM Community** (Substrate VM, Web Image and its JavaScript runtime) and the **OpenJDK class library** are GPLv2 with the Classpath Exception. The exception lets the engine be linked into a program under other terms, including a closed-source one, as long as the GPL parts keep their licence: ship their licence texts and make their source available.
- The GraalVM SDK and Web Image API classes are UPL 1.0; Jimfs and a second Guava shaded into Web Image are Apache-2.0.

`THIRD_PARTY_NOTICES.md` lists every component. Each release adds `THIRD_PARTY_NOTICES.txt` (all texts in one file, including the OpenJDK `legal/` notices of the JDK modules in the image).

**Bill of materials.** The build asks Web Image for what is in the image (analysis call tree, image heap, substitutions, and the compiled functions named in the `.wat` text) and maps every class to its source file and licence header (`scripts/bom.mjs`). It also matches the Web Image JavaScript runtime files in `apexdiag.mjs`. The build fails if a class cannot be mapped, or if any GPL file in the image lacks the Classpath Exception. The result is `bom.json` and `bom.md` on every release.

One exception is allowed, and it is listed first in `bom.md` under "Pending counsel review". Four files of JVMCI, the JDK's compiler interface (module `jdk.internal.vm.ci`), are GPLv2 *without* the Classpath Exception: `JavaKind`, `MetaUtil`, `DeoptimizationReason` and `DeoptimizationAction` from `jdk.vm.ci.meta`. Substrate VM's own runtime refers to them; the engine's code does not. The few JVMCI methods Web Image would compile in (name conversions in the error reporting for missing reflection metadata, and the byte size of array elements) are replaced by our own MIT code (`engine/src/sp/apexdiag/svm/JvmciSubstitutions.java`). What remains of those four files is data: enum constants (names and ordinals), class names and type metadata. The build accepts that data, and fails if compiled code from any such file returns. Counsel decides whether the data is acceptable.

The BOM does not cover classes that are in the image only as a type entry (a name and type-check data, no code and no objects): `-H:+PrintUniverse`, the only report that lists those, crashes Web Image builds of GraalVM 25.6. A local run with it found about 2,250 such types, 38 of them more JVMCI interfaces and classes. That is type data only, like the four files above.

**Corresponding source.** Each release carries `source-graal-<tag>.tar.gz`, `source-labs-openjdk-<tag>.tar.gz` and `source-mx-<tag>.tar.gz`: `git archive` of the exact commits in `pins.env`, plus this repository's own source with the build scripts. The source therefore stays available next to the binaries even if the upstream tags or downloads disappear. Building again also needs binaryen (Apache-2.0) and the third-party libraries mx downloads (pinned by digest in GraalVM's `suite.py` files); none of them is GPL.

## Build locally

Needs bash, git, curl, tar, unzip, Python 3, Node 24 or later, and a C toolchain (Linux: `build-essential`; macOS: Xcode command line tools). Runs on Linux x86_64 and aarch64 and on macOS arm64. About 10 GB disk.

```sh
scripts/build.sh                       # WORK=./work by default
pnpm test                              # regression suite against work/dist
```

The script downloads and verifies every input in `pins.env`, builds GraalVM Community with Web Image from source with `mx` (the slow step; it is reused from `work/graalvm` afterwards), builds `stdlib.json`, compiles `engine/` and runs Web Image. Results: `work/dist/` (engine files) and `work/report/` (bill of materials and notices).

The build is reproducible from pinned inputs, not bit for bit: Native Image output varies between runs (even with `--parallelism=1`). `stdlib.json` is byte-identical across builds. `apexdiag.wasm` differs in layout, and `apexdiag.mjs` can differ in the internal import names it shares with the `.wasm`, so the two form a matched pair: always take both from the same release. Behaviour is what the regression suite checks. A release's `SHA256SUMS` identifies the bytes that were published.

### GraalVM internals this build depends on

Check these whenever `GRAAL_TAG` changes:

- `scripts/make-dist.mjs` turns Web Image's script wrapper into the ES module `apexdiag.mjs`. It relies on internal names of the wrapper (`GraalVM.Config`, `config.wasm_path`, `GraalVM.run` and the `load_cmd_args` start block) and fails loudly when that layout changes.
- `engine/src/sp/apexdiag/svm/JvmciSubstitutions.java` substitutes JVMCI methods by name (see [Licences](#licences)). The image build fails if a target disappears; the BOM fails if new JVMCI code appears.
- The marshalling fix from the earlier formatter study (reading a Java `char[]` through the wrapper's `conversion.unproxy` and `getExport('array.char.read')` instead of `JSString.of`) is **not** used: this engine returns a few short diagnostic lines per check, so the stock `JSString.of` path is cheap enough and the fix was not carried over. If a future API returns large strings, that fix applies, and it depends on those two wrapper internals.

### Release by hand

If CI cannot build, the same scripts produce the same assets locally:

```sh
git tag v0.1.1 && git push origin v0.1.1   # CI then fails or is cancelled; the tag stays
scripts/build.sh && pnpm test
scripts/release-assets.sh v0.1.1           # work/release, including SHA256SUMS
gh release create v0.1.1 work/release/* --verify-tag --title v0.1.1 --notes "Built locally on <platform>."
```

A local build on another platform (macOS) can produce different bytes; the release notes say where it was built, and `SHA256SUMS` covers what was published.

## CI

`.github/workflows/build.yml` runs on pull requests, on `main` and on `v*` tags:

1. Restores the GraalVM build from cache (key: the GraalVM, mx, labsjdk and binaryen pins), otherwise builds it.
2. Runs `scripts/build.sh`, including the bill of materials and its Classpath Exception check.
3. Runs the regression suite (`test/`) on public data only.
4. On a tag: `scripts/release-assets.sh`, then a separate job with write permission publishes the GitHub Release. It refuses to overwrite an existing release.

The runner is set in one place: the repository variable `BUILD_RUNNER`, defaulting to `blacksmith-8vcpu-ubuntu-2404` (8 vCPU, 32 GB RAM, 160 GB disk). Set `BUILD_RUNNER=ubuntu-latest` to use GitHub's standard runner.

## Regression suite

`test/run.mjs` loads the built engine in Node, drives it through the same protocol as the extension, and checks:

- 32 synthetic cases with exact expected diagnostics (classes, triggers, anonymous Apex, SObjects and relationships, Schema tokens, labels, pages, flows, namespaces, incomplete inputs, API versions, `reset`);
- no false positives on trailheadapps/apex-recipes (CC0-1.0) at a pinned commit: 134 of 142 files must check clean, with a hand-written schema of the standard objects they use; 8 files are excluded with a reason each;
- recall on deterministic injected errors in those files (unknown variable, method or field, String into a typed variable, removed return): 323 of 325, both misses are field names inside SOQL, which the engine does not check.

The suite takes about 10 seconds. See `test/README.md`. No data from any Salesforce org is used or stored here.

## Limitations

- Needs WasmGC and `exnref` (Chrome 137+). Elsewhere the engine does not load.
- Diagnostics are only as good as the inputs the host supplies: missing SObjects, fields or classes show up as errors.
- The Jorje jar is from February 2026. Newer Apex syntax (for example multi-line string literals, `String.template`) is not understood.
- Installed-package classes known only through Tooling SymbolTables have erased generics.
- About 120–300 MB of memory in a browser page, depending on how many types a session compiles.

## Layout

```text
engine/src/      Java layer over Jorje (Checker, Host, SObjects, WebMain, ...); svm/: JVMCI substitutions
stdlib/          build-stdlib.mjs and hand-written patches for stdlib.json
scripts/         build.sh, make-dist.mjs, bom.mjs, notices.mjs, release-assets.sh, fetch-apex-recipes.sh
test/            regression suite
licenses/        third-party licence texts
pins.env         every pinned input
```
