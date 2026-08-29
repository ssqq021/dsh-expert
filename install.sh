#!/usr/bin/env bash
# dsh-expert installer for macOS / Linux.
# Copies the four expert packages into a deepseek-harness checkout and prints
# the exact commands to finish the install. Refuses to overwrite existing
# expert packages.
#
# Usage:
#   bash install.sh /path/to/deepseek-harness

set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: bash install.sh /path/to/deepseek-harness" >&2
  exit 2
fi

HARNESS="$1"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -f "$HARNESS/pnpm-workspace.yaml" ]; then
  echo "error: $HARNESS does not look like a deepseek-harness checkout (no pnpm-workspace.yaml)" >&2
  exit 1
fi

PAIRS=(
  "packages/expert/expert"
  "packages/expert/tool-expert"
  "packages/expert/expert-bundle"
  "packages/client/ui-expert"
)

for REL in "${PAIRS[@]}"; do
  SRC="$REPO/$REL"
  DST="$HARNESS/$REL"
  if [ -e "$DST" ]; then
    echo "error: refusing to overwrite existing $DST - remove it first, or merge manually." >&2
    exit 1
  fi
  mkdir -p "$(dirname "$DST")"
  cp -R "$SRC" "$DST"
  echo "copied $REL -> $REL"
done

echo
echo "Next steps:"
echo "  cd <your harness>"
echo "  pnpm install"
echo "  pnpm dsh plugin --profile <name> add @deepseek-ai/dsh-expert-bundle"
echo "  pnpm dsh --profile <name>"
echo
echo "Then mount the model tools in your agent preset cordis.yml:"
echo "  - id: tool-expert"
echo "    name: '@deepseek-ai/dsh-tool-expert'"
echo "    config:"
echo "      provider: spawn"
