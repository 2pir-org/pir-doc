# Права и условия распространения

πR Doc © 2026 Михаил Спиридонов. SuperDoc и SDK © Harbour Enterprises, Inc. и участники проекта.
Вы вправе изучать, изменять и передавать программу на условиях GNU AGPL версии 3. Программа предоставляется без гарантий в пределах, допускаемых законом, если иное не согласовано отдельно. Полный текст лицензии находится в файле LICENSE и после уведомлений на странице «AGPLv3». Исходники доступны по ссылке «Исходный код πR Doc».

27 декабря 2026 года в πR Doc 0.1.2 добавлены публичный журнал событий, уведомления и комплект исходников SuperDoc 1.47.6, SDK 1.23.3 и CLI 0.23.2. Исходные лицензии и уведомления о сторонних компонентах включены в дерево исходников SuperDoc. Версии и ревизии перечислены в upstream/sources.json. Инструкции приведены в README.md.

# Состав программы и лицензии

πR Doc распространяется на условиях GNU Affero General Public License версии 3 (файл `LICENSE`).
Программа работает на перечисленных ниже компонентах; их лицензии приведены по данным npm на 4 декабря 2026 года.

| Компонент | Версия | Лицензия | Назначение |
|---|---|---|---|
| `superdoc` | 1.47.7 | AGPL-3.0 | Веб-редактор DOCX в браузере: режим предложений, отслеживаемые изменения, комментарии |
| `@superdoc-dev/sdk` и его бинарники `@superdoc-dev/sdk-*` | 1.23.4 | AGPL-3.0 (текст в пакете бинарника) | Движок документов: агент читает и предлагает правки в комнате, сохраняет версии |
| `@hocuspocus/server`, `@hocuspocus/provider` | 2.15.3 | MIT | Сервер комнат совместной работы и клиентское подключение к ним |
| `yjs`, `y-prosemirror`, `y-websocket`, `y-protocols`, `lib0` | — | MIT | Общее состояние документа (CRDT) и его синхронизация |
| `prosemirror-*` | — | MIT | Модель текста, на которой построен редактор |
| `vue`, `pinia`, `konva` и прочие зависимости `superdoc` | — | MIT | Внутренние зависимости редактора |
| `@modelcontextprotocol/sdk`, `zod` | 1.32.2, 4.4.3 | MIT | Сервер MCP |
| `ws` | 8.23.1 | MIT | WebSocket в том же HTTP-порте |

Служебные средства разработки (в поставку не входят): `vite` (MIT), `playwright-core` (Apache-2.0), `docx` (MIT) — пробный договор для тестов.

## Почему линия SuperDoc 1.x, а не 2.x

Актуальный пакет `superdoc` 2.x (2.37.0) зависит от `@superdoc/docx-engine` — закрытого компонента под отдельной проприетарной лицензией (запрет передавать его третьим лицам, отдельные условия об обработке материалов движка средствами ИИ, автоматическое расторжение). Для открытой программы, которую заказчики ставят в своём контуре, это не подходит. Линия 1.x полностью открытая (AGPL-3.0) и продолжает выходить: 1.47.6 опубликован 4 декабря 2026 года (тег `legacy`). Версии закреплены в `package.json`; право ветвления даёт сама AGPL.

## Изменения SuperDoc в πR Doc от 12 декабря 2026 года

При сборке веб-редактора модуль `web/superdoc-ru.js` меняет строки интерфейса и формат дат в двух модулях SuperDoc 1.47.7. Воспроизвести эту редакцию можно из исходников проекта командами `npm ci` и `npm run build`. Перевод поставляется на условиях AGPL-3.0 вместе с остальным кодом программы.

## Телеметрия SuperDoc

Редактор SuperDoc по умолчанию отправляет событие на `ingest.superdoc.dev` при каждом открытии документа. В πR Doc телеметрия выключена (`telemetry: { enabled: false }` в `web/doc.js`), а страницы получают заголовок Content-Security-Policy, запрещающий запросы куда-либо, кроме своего сервера. Сквозная проверка `test/e2e.mjs` следит за исходящими запросами; контрольный опыт с включённой телеметрией показал, что такая проверка утечку видит.

## Изменения πR Doc от 27 декабря 2026 года

Выпуск 0.1.1 содержит единый сервер и веб-интерфейс для самостоятельной работы и подключения через портал. Добавлена выдача исходников со страниц программы. Настройки входа задаются при запуске. Обмен замечаниями и документами с порталом выполняется через сообщения браузера.

В версии 0.1.5 скачивание выдаёт сохранённый DOCX с проверкой SHA-256. Веб-редактор и SDK 1.23.4 с CLI 0.23.3 используют SuperDoc 1.47.7 из одной ревизии.

В версии 0.1.4 уточнена синхронизация для наблюдателя, закрывается документ при отзыве доступа и изолированы рабочие копии SDK.

В версии 0.1.3 добавлены раздельные профили портала и допуски агентов, перенос личных документов, обновление билета комнаты при восстановлении связи и очистка закрытых обсуждений при выдаче DOCX. Для обработки архивов и XML используются следующие компоненты.

### fflate 0.8.3

MIT License

Copyright (c) 2026 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### @xmldom/xmldom 0.9.12

Copyright 2019 - present Christopher J. Brody and other contributors, as listed in: https://github.com/xmldom/xmldom/graphs/contributors
Copyright 2012 - 2017 @jindw <jindw@xidea.org> and other contributors, as listed in: https://github.com/jindw/xmldom/graphs/contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
