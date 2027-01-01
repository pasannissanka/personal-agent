#!/usr/bin/env bash
# Builds the page of the desktop app: dist/web/, and dist/web.js.map, which names every package in it for the licence
# texts of the installer (apps/desktop/installer/stage.ts). The map does not ship.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
export CI=1
# Expo's tool sends usage data without the first (C-20), and asks its servers for versions without the second. The third
# keeps it from reading .env files, whose EXPO_PUBLIC_* values would become a part of the page (C-21).
export EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 EXPO_NO_DOTENV=1
unset "${!EXPO_PUBLIC_@}"
rm -rf dist
# --clear: nothing from an earlier build.
pnpm exec expo export --platform web --source-maps external --clear --output-dir dist/web
# Fails when there is more than one script.
mv dist/web/_expo/static/js/web/*.js.map dist/web.js.map
rm dist/web/metadata.json
# The window for the setup: the same script in a page of its own, which src/main.tsx tells apart by the name.
sed 's|<title>Home Node</title>|<title>Models and budgets</title>|' dist/web/index.html > dist/web/setup.html
