#!/bin/sh
# Запуск из корня распакованных исходников. Каталог результата должен быть новым.
set -eu
[ "$#" = 1 ] || { echo 'Задайте новый каталог для сборки зависимостей.' >&2; exit 2; }
mkdir "$1"
out=$(cd "$1" && pwd)
export CI=1
[ "$(pnpm --version)" = 10.25.0 ]
[ "$(bun --version)" = 1.3.11 ]
python3 -B - <<'PY'
import hashlib, json
from pathlib import Path
for item in json.loads(Path("upstream/sources.json").read_bytes())["sources"]:
    if hashlib.sha256(Path(item["file"]).read_bytes()).hexdigest() != item["sha256"]:
        raise SystemExit("Не совпадает контрольная сумма " + item["file"])
PY
tar xzf upstream/superdoc-1.47.7.tar.gz -C "$out"
cd "$out/superdoc-1.47.7"
pnpm install --frozen-lockfile
pnpm --prefix packages/superdoc run build
pnpm run docapi:sync
bun apps/cli/scripts/export-sdk-contract.ts
node packages/sdk/codegen/src/generate-all.mjs
pnpm --prefix packages/sdk/langs/node run build
pnpm --prefix apps/cli run build:native:host
echo "Веб-редактор собран в $PWD/packages/superdoc/dist"
echo "SDK собран в $PWD/packages/sdk/langs/node/dist"
echo "Движок собран в $PWD/apps/cli/artifacts"
