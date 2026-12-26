#!/bin/bash
# Первый запуск πR Doc во временном каталоге и прогон запросов API (без браузера).
set -uo pipefail
P="$(cd "$(dirname "$0")/.." && pwd)" || exit 1
umask 077
T=$(mktemp -d) || exit 1
export PIR_DOC_DATA="$T/data" PIR_DOC_PORT=8099 PIR_DOC_HOST=127.0.0.1
cd "$P"
nohup node server/index.mjs >| "$T/server.log" 2>&1 &
PID=$!
trap 'kill "$PID" 2>/dev/null || true; rm -rf "$T"' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null -m 1 http://127.0.0.1:8099/api/health && break; sleep 0.5; done
echo "== журнал сервера =="; cat "$T/server.log" | cut -c1-200
B=http://127.0.0.1:8099
echo "== health =="; curl -s -m 5 $B/api/health; echo
echo "== страницы =="; curl -s -o /dev/null -m 5 -w "index: HTTP %{http_code}, %{content_type}\n" $B/; curl -s -o /dev/null -m 5 -w "doc: HTTP %{http_code}\n" $B/doc.html; curl -s -D - -o /dev/null -m 5 $B/ | grep -i -E "content-security|x-frame|content-type" | cut -c1-160
echo "== без входа =="; curl -s -m 5 -w " [%{http_code}]\n" $B/api/documents
echo "== первый пользователь =="; curl -s -m 5 -D "$T/h1" -o /dev/null -w " [%{http_code}]\n" -H 'content-type: application/json' -d '{"name":"Анна Петрова"}' $B/api/users; grep -i "set-cookie" "$T/h1" | sed -E 's/pir_doc_session=[^;]+/pir_doc_session=<скрыто>/' | cut -c1-160
COOKIE=$(grep -i "set-cookie" "$T/h1" | sed -E 's/^[Ss]et-[Cc]ookie: (pir_doc_session=[^;]+);.*/\1/')
status=$(curl -s -m 5 -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d '{"name":"Сам"}' "$B/api/users")
[ "$status" = 403 ] || { echo "Ожидался запрет повторной регистрации, получен HTTP $status"; exit 1; }
echo "== выгрузка DOCX =="; curl -s -m 120 -w " [%{http_code}]\n" -b "$COOKIE" -F "file=@$P/test/fixtures/contract.docx" -F "title=Договор поставки № 17" $B/api/documents | cut -c1-500
ID=$(curl -s -m 5 -b "$COOKIE" $B/api/documents | python3 -c "import json,sys; print(json.load(sys.stdin)[0]['id'])")
echo "id документа: $ID"
curl -fsS -o /dev/null -m 5 -b "$COOKIE" "$B/api/documents/$ID/collab-token" || exit 1
echo "== пригласить агента и запросить список =="; curl -s -m 5 -b "$COOKIE" -X POST -H 'content-type: application/json' -d '{}' $B/api/documents/$ID/agent | python3 -c "import json,sys; d=json.load(sys.stdin); print('участники:', [(m['name'], m['role']) for m in d['members']])"
echo "== токен агента =="; PIR_DOC_DATA="$T/data" node server/cli.mjs agent-token >| "$T/agent.token"; echo "(прочитан, $(wc -c < "$T/agent.token" | tr -d ' ') байт)"
echo "== MCP без токена =="; curl -s -m 5 -w " [%{http_code}]\n" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}' $B/mcp | cut -c1-160
echo "== журнал сервера (хвост) =="; tail -n 8 "$T/server.log" | cut -c1-220
