#!/usr/bin/env bash
# Fetches the regression corpus (trailheadapps/apex-recipes, CC0-1.0) at its pinned commit into
# $WORK/apex-recipes.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../pins.env
source "$ROOT/pins.env"
DIR=${WORK:-$ROOT/work}/apex-recipes
if [[ ! -d $DIR/.git ]]; then
  git init -q "$DIR"
  git -C "$DIR" fetch -q --depth 1 "$APEX_RECIPES_REPO" "$APEX_RECIPES_COMMIT"
  git -C "$DIR" checkout -q FETCH_HEAD
fi
[[ $(git -C "$DIR" rev-parse HEAD) == "$APEX_RECIPES_COMMIT" ]] || { echo "$DIR is not at $APEX_RECIPES_COMMIT" >&2; exit 1; }
