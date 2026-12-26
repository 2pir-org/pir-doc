#!/bin/bash
# Проверка собранного образа: контейнер стартует, документ создаётся из DOCX движком внутри контейнера, MCP отвечает.
set -uo pipefail
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
P="$(cd "$(dirname "$0")/.." && pwd)" || exit 1
NAME=pir-doc-check-$$
B=http://127.0.0.1:18080
T=$(mktemp -d "${TMPDIR:-/tmp}/pir-doc-docker-XXXXXX")
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
docker image inspect pir-doc:local >/dev/null 2>&1 || { echo "нет образа pir-doc:local — соберите: docker build -t pir-doc:local ."; exit 2; }
docker run -d --name "$NAME" -p 127.0.0.1:18080:8080 pir-doc:local >/dev/null || { echo "контейнер не запустился"; exit 1; }
for i in $(seq 1 60); do curl -s -o /dev/null -m 2 $B/api/health && break; sleep 1; done
echo "== health =="; curl -s -m 5 $B/api/health; echo
echo "== размер образа =="; docker image ls pir-doc:local --format '{{.Size}}'
echo "== первый пользователь =="
curl -s -m 5 -D "$T/h" -o /dev/null -H 'content-type: application/json' -d '{"name":"Анна Петрова"}' $B/api/users
COOKIE=$(grep -i "set-cookie" "$T/h" | sed -E 's/^[Ss]et-[Cc]ookie: (pir_doc_session=[^;]+);.*/\1/')
echo "== выгрузка DOCX (комнату создаёт движок документов внутри контейнера) =="
curl -s -m 180 -w " [%{http_code}]\n" -b "$COOKIE" -F "file=@$P/test/fixtures/contract.docx" -F "title=Договор поставки № 17" $B/api/documents | python3 -c "import json,sys; raw=sys.stdin.read(); body,_,code=raw.rpartition(' ['); d=json.loads(body); print({k:d.get(k) for k in ('title','seeded','myRole')}, '['+code.strip())"
ID=$(curl -s -m 5 -b "$COOKIE" $B/api/documents | python3 -c "import json,sys; print(json.load(sys.stdin)[0]['id'])")
curl -s -m 5 -o /dev/null -b "$COOKIE" -X POST -H 'content-type: application/json' -d '{}' $B/api/documents/$ID/agent
echo "== токен агента из контейнера =="
TOKEN=$(docker exec "$NAME" node server/cli.mjs agent-token)
echo "(прочитан, ${#TOKEN} символов)"
echo "== страница редактора из контейнера =="; curl -s -m 5 -o /dev/null -m 5 -w "HTTP %{http_code}\n" $B/doc.html
echo "== MCP против контейнера =="
PIR_DOC_CHECK_TOKEN="$TOKEN" node "$P/scripts/mcp-check.mjs" "$B" 2>&1 | cut -c1-260 | sed -n '1,8p;16,40p'
echo "== установка пакета внутри контейнера: внешние адреса в журнале =="; docker logs "$NAME" 2>&1 | tail -n 5 | cut -c1-200
echo "== исходный файл не изменился после работы агента =="; curl -s -m 10 -b "$COOKIE" -o "$T/source.docx" -w "HTTP %{http_code}\n" $B/api/documents/$ID/source.docx; cmp -s "$T/source.docx" "$P/test/fixtures/contract.docx" && echo "совпадает с загруженным" || echo "ОТЛИЧАЕТСЯ"
