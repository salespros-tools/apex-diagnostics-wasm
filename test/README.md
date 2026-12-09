# Engine regression suite

`node test/run.mjs --dist <engine dir> --apex-recipes <checkout>` (Node 24 or later, no dependencies) loads `apexdiag.mjs`, `apexdiag.wasm` and `stdlib.json` from `<engine dir>` and drives the engine through `lib/session.mjs`, a port of the extension's engine session: PENDING answers, check rounds, label/page/flow/namespace sets, `reset`. It exits non-zero on any failure and prints a scorecard.

## What runs

1. **Synthetic cases** (`synthetic/*.json`): small sources against a small fixture org, each with its exact expected diagnostics or `"incomplete"`.
2. **False positives**: every class and trigger of apex-recipes must check clean, except the files in `apex-recipes/excluded.txt` (one reason each).
3. **Recall**: `lib/mutate.mjs` injects one compile error per kind (unknown variable, method, field; String into a typed variable; removed return) into each clean file. Each mutant must be reported on its line.

## Data and licences

- [trailheadapps/apex-recipes](https://github.com/trailheadapps/apex-recipes), CC0-1.0, pinned in `pins.env` (`APEX_RECIPES_COMMIT`); `scripts/fetch-apex-recipes.sh` fetches it. Its custom objects, fields, classes, labels and flows come from its own files.
- `schema/standard-objects.txt`: standard objects, hand-written from public Salesforce documentation. No org data.
- Everything else here is original to this repository.

## Updating the baseline

The suite fails when recall drops below `apex-recipes/recall-baseline.json` or when a mutant outside its `knownMisses` is missed. After an intended change:

```
node test/run.mjs --dist <dir> --apex-recipes <checkout> --write-baseline
```

Replace every `TODO` reason it writes and commit the file. When the pinned commit changes, update `pins.env`, `excluded.txt` and the baseline together.
