// Сквозная проверка πR Doc по приёмке ТЗ (пункт 11): два сотрудника и агент на одном DOCX.
// Запуск: node test/e2e.mjs   (нужен Chromium: путь в PIR_DOC_CHROME, иначе ищется в кэше Playwright)
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/index.mjs';

// отдельно запущенный браузер с временным профилем: профиль пользователя не затрагивается
const CHROME = (process.env.PIR_DOC_CHROME ?? process.env.SVOD_CHROME) ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Yandex.app/Contents/MacOS/Yandex',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].find((file) => existsSync(file));
if (!CHROME) { console.error('не найден Chromium: задайте PIR_DOC_CHROME'); process.exit(2); }

const dataDir = mkdtempSync(join(tmpdir(), 'pir-doc-e2e-'));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
const app = await createApp({ env: { PIR_DOC_DATA: dataDir, PIR_DOC_PORT: String(port), PIR_DOC_FRAME_ANCESTORS: "'self'", PIR_DOC_HOST: '127.0.0.1' }, log: () => {} });
await app.listen();
const { store, auth } = app;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`); };

// ---- участники ----
const anna = store.createUser({ name: 'Анна Петрова' }).user;
const agentToken = app.config.agentToken;
store.ensureAgent(app.config.agentName);
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const external = new Set();
async function trackRoom(page) {
  await page.addInitScript(() => {
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        if (new URL(this.url).pathname === '/collab') window.testRoom = this;
      }
    };
  });
}
async function openPage(user, path) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.addCookies([{ name: 'pir_doc_session', value: auth.issueSession(user.id), url: base, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  await trackRoom(page);
  page.on('request', (r) => { if (!r.url().startsWith(base)) external.add(new URL(r.url()).host); });
  page.on('pageerror', (e) => console.log(`  [страница ${user.name}: ошибка] ${String(e).slice(0, 160)}`));
  await page.goto(`${base}${path}`);
  return { context, page };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitReady(page) {
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 90_000 });
  await page.waitForTimeout(1500);
}
const pageText = (page) => page.evaluate(() => document.body.innerText);
async function clickDownload(page) {
  if (!await page.isVisible('#download')) await page.click('#doc-more summary');
  await page.click('#download');
}
async function sameVersion(page, record, n, action) {
  const [download] = await Promise.all([page.waitForEvent('download', {timeout: 30000}), action()]);
  const bytes = readFileSync(await download.path());
  const entry = record.versions.find(v => v.n === n);
  check(`скачан весь DOCX версии ${n} с исходной SHA-256`,
    bytes.equals(readFileSync(store.versionPath(record.id, n))) &&
    createHash('sha256').update(bytes).digest('hex') === entry.sha256);
}
async function until(fn, label, timeout = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await fn()) return true; await wait(500); }
  console.log(`  таймаут: ${label}`);
  return false;
}
// вызов Document API в странице
const docApi = (page, method, params) => page.evaluate(async ({ method, params }) => {
  const [group, name] = method.split('.');
  return JSON.parse(JSON.stringify(await window.__superdoc.activeEditor.doc[group][name](params) ?? null));
}, { method, params });

// Подтверждение MCP ещё не означает, что второй редактор получил ветку через WebSocket.
async function replyToAgent(page, commentId, text) {
  const received = await until(async () => {
    const {items} = await docApi(page, 'comments.list', {includeResolved: false, limit: 100});
    return items.some(item => item.id === commentId);
  }, 'доставка комментария второму сотруднику');
  if (!received) throw new Error('Второй редактор не получил ветку для ответа');
  await docApi(page, 'comments.create', {parentCommentId: commentId, text});
}

// MCP-клиент агента
const mcp = new Client({ name: 'pir-doc-e2e', version: '1' });
await mcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), { requestInit: { headers: { Authorization: `Bearer ${agentToken}` } } }));
const tool = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return JSON.parse(r.content[0].text); };

try {
  const assets = resolve('web/dist/assets');
  const bundle = readdirSync(assets).filter(name => name.endsWith('.js')).map(name => readFileSync(join(assets, name), 'utf8')).join('\n');
  check('диалоги ссылки, цвета и поиска команд переведены в собранном редакторе',
    ['Якорь на странице', 'Перейти к закладке ', 'Сведения о ссылке', 'Изменить ссылку', 'Добавить ссылку', ' Удалить ', ' Нет ', 'Свои цвета', 'Команды не найдены']
      .every(label => bundle.includes(label)) &&
    !/"(?:Page anchor|Go to |Link details|Edit link|Add link| Remove | None |Custom colors|Searching:|No matching commands)"/u.test(bundle));
  // ---- 1. документ и агент ----
  const document = store.createDocument({ title: 'Договор поставки № 17', ownerId: anna.id, tempDocx: resolve('test/fixtures/contract.docx') });
  await app.agent.seed(document);
  store.setMember(document, 'agent', 'suggester');
  check('документ загружен, комната создана из DOCX', document.seeded === true);

  // ---- 2. агент предлагает правку с пояснением и задаёт вопрос ----
  const suggestion = await tool('suggest_replacement', { document_id: document.id, find: '10 (десяти) рабочих дней', replace: '30 (тридцать) календарных дней', comment: 'СРОК-ПО-ШАБЛОНУ: для этой категории товара — 30 календарных дней.' });
  const question = await tool('add_comment', { document_id: document.id, find: 'неустойку', text: 'ВОПРОС-АГЕНТА: подтвердите размер неустойки.' });
  check('агент внёс предложение с пояснением и комментарий', Boolean(suggestion.commentId && question.commentId));

  // ---- 3. первый сотрудник открывает документ ----
  const a = await openPage(anna, `/doc.html?id=${document.id}`);
  await waitReady(a.page);
  const csp = (await a.page.request.get(`${base}/`)).headers()['content-security-policy'] ?? '';
  check('страница защищена CSP (запросы только к своему серверу)', csp.includes("connect-src 'self'") && csp.includes("default-src 'self'"));
  // вставленный текст правки идёт в странице вперемежку с зачёркнутым старым — ищем куски нового текста
  const showsChange = (page) => page.evaluate(() => {
    const inserted = [...document.querySelectorAll('#editor .track-insert-dec, #editor .is-inserted')].map((n) => n.textContent).join('');
    return inserted.includes('(тридцать)') && inserted.includes('календарны');
  });
  check('владелец видит правку агента как отслеживаемую (вставленный текст отмечен)', await until(() => showsChange(a.page), 'правка в первом окне'));
  check('владелец видит пояснение агента', await until(async () => (await pageText(a.page)).includes('СРОК-ПО-ШАБЛОНУ'), 'пояснение в первом окне'));
  const termCard = page => page.locator('.comments-dialog', {hasText: 'СРОК-ПО-ШАБЛОНУ'}).first();
  const card = await termCard(a.page).innerText();
  check('замена с пояснением в одной русской карточке', card.includes('Замена ') &&
    card.includes('10 (десяти) рабочих дней') && card.includes('30 (тридцать) календарных дней') &&
    !/Replaced|[AP]M\b/u.test(card));
  check('срок нельзя принять частично', (await tool('list_suggestions', {document_id: document.id})).length === 1);
  check('владелец видит вопрос агента', (await pageText(a.page)).includes('ВОПРОС-АГЕНТА'));
  await a.page.screenshot({ path: join(dataDir, '1-owner.png') });

  // Отдельный экспорт с разметкой по-прежнему должен открываться в новой комнате.
  if (!await a.page.isVisible('#download-final')) await a.page.click('#doc-more summary');
  await a.page.click('#download-final');
  await a.page.check('#export-dialog [value=markup]');
  const [firstDownload] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#export-save')]);
  const firstFile = join(dataDir, 'one-change.docx');
  await firstDownload.saveAs(firstFile);
  const firstXml = execFileSync('unzip', ['-p', firstFile, 'word/document.xml'], {encoding: 'utf8'});
  check('браузер выгрузил одну пару удаления и вставки', firstXml.match(/<w:ins /gu)?.length === 1 && firstXml.match(/<w:del /gu)?.length === 1);
  const copy = store.createDocument({title: 'Повторный импорт', ownerId: anna.id, tempDocx: firstFile});
  await app.agent.seed(copy);
  const imported = await openPage(anna, '/doc.html?id=' + copy.id);
  await waitReady(imported.page);
  check('пояснение видно на правке после импорта DOCX', await until(async () =>
    await termCard(imported.page).isVisible() && (await termCard(imported.page).innerText()).includes('Замена '), 'повторный импорт'));
  await termCard(imported.page).locator('.tracked-change').first().click();
  await termCard(imported.page).locator('[data-comment-action="reject"]').first().click({timeout: 10000});
  check('отклонение одним нажатием возвращает исходный срок', await until(async () =>
    (await docApi(imported.page, 'trackChanges.list', {})).total === 0 &&
    (await pageText(imported.page)).includes('10 (десяти) рабочих дней'), 'единое отклонение'));
  await clickDownload(imported.page);
  await imported.page.waitForSelector('#download-dialog[open]');
  check('без версий доступно сохранение первой версии', await imported.page.isHidden('#download-previous') &&
    await imported.page.isVisible('#download-save'));
  await imported.page.keyboard.press('Escape');
  check('отмена не создаёт версию', copy.versions.length === 0);
  await clickDownload(imported.page);
  await sameVersion(imported.page, copy, 1, () => imported.page.click('#download-save'));
  await imported.context.close();
  const reopened = await openPage(anna, '/doc.html?id=' + copy.id);
  await waitReady(reopened.page);
  await sameVersion(reopened.page, copy, 1, () => clickDownload(reopened.page));
  check('повторное открытие и скачивание не создают новую версию', copy.versions.length === 1);
  await reopened.context.close();

  const separate = store.createDocument({title: 'Вставка и удаление', ownerId: anna.id,
    tempDocx: resolve('test/fixtures/contract.docx')});
  await app.agent.seed(separate);
  store.setMember(separate, 'agent', 'suggester');
  await tool('suggest_replacement', {document_id: separate.id, find: '10 (десяти) рабочих дней', replace: '', comment: 'УДАЛЕНИЕ-СРОКА'});
  await tool('suggest_insertion', {document_id: separate.id, after: 'неустойку', text: ' по договору', comment: 'ДОБАВЛЕНИЕ-ССЫЛКИ'});
  const saved = await app.agent.snapshot(separate.id, dataDir);
  await app.agent.release(separate.id);
  const separateCopy = store.createDocument({title: 'Импорт отдельных правок', ownerId: anna.id, tempDocx: saved});
  await app.agent.seed(separateCopy);
  const singles = await openPage(anna, '/doc.html?id=' + separateCopy.id);
  await waitReady(singles.page);
  for (const [note, phrase] of [['УДАЛЕНИЕ-СРОКА', '10 (десяти) рабочих дней'], ['ДОБАВЛЕНИЕ-ССЫЛКИ', 'по договору']]) {
    const dialog = singles.page.locator('.comments-dialog', {hasText: note}).first();
    check('после импорта пояснение в карточке ' + note, await until(async () =>
      await dialog.isVisible() && (await dialog.locator('.tracked-change').first().innerText()).includes(phrase), note));
  }
  await singles.page.click('#changes-toggle');
  const selectChanges = singles.page.locator('#changes-entries input');
  await selectChanges.nth(0).check({timeout: 7000});
  await selectChanges.nth(1).check();
  await singles.page.click('#combine-changes');
  await singles.page.getByRole('button', {name: 'Отклонить группу'}).click({timeout: 8000});
  check('ручная группа из Word отклоняется одним действием', await until(async () =>
    (await docApi(singles.page, 'trackChanges.list', {})).total === 0 &&
    (await pageText(singles.page)).includes('10 (десяти) рабочих дней'), 'групповое решение', 5000));
  await singles.context.close();

  // Проверка договора использует собственную кнопку внесения правки.
  const review = store.createDocument({title: 'Проверка', ownerId: anna.id,
    tempDocx: resolve('test/fixtures/contract.docx'), reviewKey: 'a'.repeat(64)});
  await app.agent.seed(review);
  const report = await openPage(anna, '/');
  const host = report.page;
  await host.evaluate(({id, hash}) => {
    window.findings = {test: {id: 'term', location: {clause: '2.1'},
      quote: 'Поставщик обязуется поставить товар в течение 10 (десяти) рабочих дней с даты получения предварительной оплаты.',
      suggestion: 'Поставщик обязуется поставить товар в течение 30 (тридцать) календарных дней с даты получения предварительной оплаты.'}};
    const frame = document.createElement('iframe');
    frame.name = 'editor';
    frame.style.cssText = 'width:100%;height:100vh;border:0';
    addEventListener('message', event => {
      if (event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.id !== id) return;
      const {type, reviewId} = event.data;
      if (type === 'pir-doc:review') event.ports[0].postMessage({result: {
        runId: 'run-' + reviewId, sourceSha: hash, finding: window.findings[reviewId],
      }});
    });
    document.body.replaceChildren(frame);
  }, {id: review.id, hash: review.source.sha256});
  report.page = host.frame({name:'editor'});
  await report.page.goto(base + '/doc.html?id=' + review.id + '&review=test');
  await waitReady(report.page);
  // Сервер получает правку по каналу комнаты, но HTTP со связью недоступен.
  let interrupted = 0;
  await host.route('**/api/documents/*/review-links', route => {
    const req = route.request();
    if (req.method() === 'POST' && req.postDataJSON().status === 'pending') {
      interrupted++;
      return route.abort('connectionfailed');
    }
    return route.continue();
  });
  await report.page.click('#contract-review-apply', {timeout: 10000});
  check('замечание из заключения связано ровно с одной правкой', await until(async () =>
    store.getDocument(review.id).reviewLinks?.[0]?.ids.length === 1 &&
    (await docApi(report.page, 'trackChanges.list', {})).total === 1, 'правка из заключения'),
    await report.page.locator('#contract-review-status').innerText());
  check('передача связи действительно прервана', interrupted > 0);
  await report.page.goto(report.page.url());
  await waitReady(report.page);
  check('связь переживает закрытие вкладки без повторной вставки', await until(async () =>
    await report.page.isVisible('#contract-review-accept') && store.getDocument(review.id).reviewLinks.length === 1 &&
    (await docApi(report.page, 'trackChanges.list', {})).total === 1, 'восстановление связи'));
  await report.page.click('#contract-review-accept', {timeout: 10000});
  check('единое решение из заключения', await until(async () =>
    (await docApi(report.page, 'trackChanges.list', {})).total === 0 &&
    store.getDocument(review.id).reviewLinks?.[0]?.status === 'accepted', 'принятие из заключения'));
  // Без сбоя, сразу два смежных пункта в той же комнате.
  await host.unroute('**/api/documents/*/review-links');
  const quote = await report.page.evaluate(() => {
    const paragraphs = [];
    window.__superdoc.activeEditor.state.doc.descendants(node => {
      if (node.isTextblock && /^2\.[12]\./u.test(node.textContent)) paragraphs.push(node.textContent);
    });
    return paragraphs.join('\n');
  });
  const suggestion2 = quote.replace('30 (тридцать)', '40 (сорок)').replace('Датой поставки', 'Днём поставки');
  await host.evaluate(({quote,suggestion}) => {
    window.findings.second = {id: 'pair', quote, suggestion};
  }, {quote, suggestion: suggestion2});
  await report.page.goto(base + '/doc.html?id=' + review.id + '&review=second');
  await waitReady(report.page);
  await report.page.click('#contract-review-apply', {timeout: 10000});
  check('замечание к двум пунктам связано с группой', await until(async () =>
    store.getDocument(review.id).reviewLinks?.[1]?.ids.length === 2, 'связь группы', 8000),
    await report.page.locator('#contract-review-status').innerText());
  await report.page.click('#contract-review-accept', {timeout: 10000});
  check('групповое решение передано в заключение', await until(async () =>
    (await docApi(report.page, 'trackChanges.list', {})).total === 0 &&
    store.getDocument(review.id).reviewLinks?.[1]?.status === 'accepted', 'решение группы', 8000));
  await report.context.close();

  // ---- 4. приглашение и второй сотрудник с правом предложений ----
  const inviteToken = store.createInvite({ documentId: document.id, role: 'suggester', createdBy: anna.id });
  const bContext = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const bPage = await bContext.newPage();
  await trackRoom(bPage);
  bPage.on('request', (r) => { if (!r.url().startsWith(base)) external.add(new URL(r.url()).host); });
  await bPage.goto(`${base}/?invite=${inviteToken}`);
  await bPage.fill('#redeem-name', 'Борис Смирнов');
  await bPage.click('#redeem button');
  await bPage.waitForSelector('#key-saved');
  check('приглашённый получил ключ повторного входа', (await bPage.inputValue('#new-key')).length >= 24);
  await bPage.click('#key-saved');
  await bPage.waitForURL(`**/doc.html?id=${document.id}`, { timeout: 30_000 });
  await waitReady(bPage);
  check('второй сотрудник вошёл по приглашению и открыл документ', (await pageText(bPage)).includes('Борис Смирнов') || await pageText(bPage).then((t) => t.includes('ДОГОВОР ПОСТАВКИ')));
  check('второй видит правку и вопрос агента', (await pageText(bPage)).includes('ВОПРОС-АГЕНТА') && (await until(() => showsChange(bPage), 'правка во втором окне')));
  check('у первого виден второй участник', await until(async () => (await a.page.locator('#peers .author-avatar[aria-label="Борис Смирнов"]').count()) >= 1, 'участники в шапке'));

  // ---- 5. второй (право предложений) вводит текст — правка видна первому и агенту ----
  const paragraph = bPage.locator('div.superdoc-line', { hasText: 'Датой поставки считается' }).first();
  await paragraph.dblclick({ timeout: 10_000 }).catch(() => {});
  await bPage.keyboard.press('End');
  await bPage.keyboard.press('End');
  await bPage.keyboard.type(' Проверено Борисом.', { delay: 20 });
  check('ввод второго сразу виден первому', await until(async () => (await pageText(a.page)).includes('Проверено Борисом'), 'ввод второго в первом окне'));
  const state = await tool('read_document', { document_id: document.id });
  check('агент видит правку второго с автором', state.suggestions.some((s) => s.author === 'Борис Смирнов'), `${state.suggestions.length} предложений`);

  // ---- 6. второй отвечает агенту в ветке; агент читает ответ и закрывает ветку ----
  await replyToAgent(bPage, question.commentId, 'ОТВЕТ-ЮРИСТА: размер подтверждаю.');
  check('первый видит ответ в ветке', await until(async () => (await pageText(a.page)).includes('ОТВЕТ-ЮРИСТА'), 'ответ в первом окне'));
  const thread = (await tool('read_document', { document_id: document.id })).comments;
  check('агент читает ответ юриста', thread.some((c) => c.parentId === question.commentId && c.text.includes('ОТВЕТ-ЮРИСТА')));
  await tool('resolve_comment', { document_id: document.id, comment_id: question.commentId });
  check('ветка закрыта агентом', !(await tool('read_document', { document_id: document.id })).comments.some((c) => c.id === question.commentId));

  // ---- 7. первый принимает одну правку агента и отклоняет ввод второго ----
  const before = (await tool('list_suggestions', { document_id: document.id })).length;
  const accepted = state.suggestions.find((s) => s.author === app.config.agentName);
  await docApi(a.page, 'trackChanges.decide', { decision: 'accept', target: { kind: 'id', id: accepted.id } });
  const rejected = state.suggestions.find((s) => s.author === 'Борис Смирнов');
  await docApi(a.page, 'trackChanges.decide', { decision: 'reject', target: { kind: 'id', id: rejected.id } });
  check('после двух решений нет незакрытых фрагментов', before === 2 && await until(async () => {
    const current = await tool('read_document', {document_id: document.id});
    return current.suggestions.length === 0 && current.text.includes('30 (тридцать) календарных дней');
  }, 'решения по правкам', 30_000));
  check('второй видит отклонение своего ввода', await until(async () => !(await pageText(bPage)).includes('Проверено Борисом.'), 'отклонение во втором окне', 30_000));

  // Закрытие канала шлюзом и временная недоступность сервиса билетов.
  let renewed = 0;
  let resumeTicket;
  const paused = new Promise(resolve => { resumeTicket = resolve; });
  await a.page.route('**/collab-token', async route => {
    if (++renewed === 1) { await paused; return route.fulfill({status:503}); }
    if (renewed === 2) return route.fulfill({status:401});
    if (renewed === 3) return route.fulfill({status:404, json:{error:'ошибка шлюза'}});
    return route.continue();
  });
  await a.page.evaluate(() => {
    window.beforeReconnect = window.__superdoc;
    window.testRoom.close();
  });
  try {
    await a.page.waitForFunction(() => document.getElementById('save-version').disabled, null, {timeout:5000});
    const row = a.page.locator('div.superdoc-line', {hasText:'Датой поставки считается'}).first();
    await row.dblclick({timeout:8000});
    await a.page.keyboard.press('End');
    await a.page.keyboard.type(' Проверка связи.', {delay:15});
    check('правка остаётся в открытом редакторе при закрытом канале', (await pageText(a.page)).includes('Проверка связи.') &&
      !(await pageText(bPage)).includes('Проверка связи.'));
  } finally { resumeTicket(); }
  check('после разрыва новый билет запрошен повторно без перезагрузки редактора',
    await until(async () => renewed >= 4 && await a.page.evaluate(() =>
      window.__superdoc === window.beforeReconnect && document.getElementById('sync-status').textContent === 'Синхронизировано'),
    'новый билет', 20000));
  await a.page.unroute('**/collab-token');
  check('после восстановления правка дошла второму участнику', await until(async () =>
    (await pageText(bPage)).includes('Проверка связи.'),'доставка накопленных правок'));

  // ---- 8. версии и выгрузка ----
  await tool('suggest_replacement', {document_id: document.id, find: 'предварительной оплаты', replace: 'первого платежа'});
  check('новая правка поступила в открытую комнату', await until(async () =>
    (await docApi(a.page, 'trackChanges.list', {})).total === 1, 'новая правка'));
  // После принятия и отклонения у Бориса должна остаться одна открытая ветка.
  const openNote = await tool('add_comment', {document_id: document.id, find: 'Датой поставки', text: 'ОТКРЫТЫЙ-ВОПРОС'});
  await replyToAgent(bPage, openNote.commentId, 'ОТКРЫТЫЙ-ОТВЕТ');
  await a.page.click('#panel-toggle');
  // Задержка канала редактирования при доступном HTTP. Маркер не дошёл.
  await a.page.evaluate(() => {
    const send = WebSocket.prototype.send;
    const queue = [];
    WebSocket.prototype.send = function(data) { queue.push(() => send.call(this, data)); };
    window.resumeRoom = () => { WebSocket.prototype.send = send; for (const go of queue) go(); };
  });
  await a.page.click('#save-version');
  check('при задержке канала не подтверждается устаревшая версия', await until(async () =>
    (await a.page.locator('#status').textContent()).includes('Не все правки доставлены'), 'проверка доставки', 9000) &&
    store.getDocument(document.id).versions.length === 0);
  await a.page.evaluate(() => window.resumeRoom());
  await a.page.click('#save-version');
  check('версия сохранена из интерфейса', await until(async () => (await a.page.locator('#versions .version-entry button').count()) === 1, 'версия в панели', 30_000));
  if (!await a.page.isVisible('#download')) await a.page.click('#doc-more summary');
  const [download] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#download')]);
  const versionPath = store.versionPath(document.id, 1);
  // Пояснение к изменению осталось привязано к тексту как открытая ветка.
  // Ветка вопроса и ответа явно закрыта на шаге 6.
  const closedNotes = /ОТВЕТ-ЮРИСТА|ВОПРОС-АГЕНТА/;
  const commentXml = file => {
    const entries = execFileSync('unzip', ['-Z1', file], {encoding:'utf8'}).split('\n');
    return entries.includes('word/comments.xml') ? execFileSync('unzip', ['-p', file, 'word/comments.xml'], {encoding:'utf8'}) : '';
  };
  check('в сохранённом снимке нет текста закрытых обсуждений', !closedNotes.test(commentXml(versionPath)));
  const markup = join(dataDir, 'export-markup.docx');
  await download.saveAs(markup);
  check('обычная загрузка выдаёт точную сохранённую версию без нового экспорта',
    document.versions.length === 1 && readFileSync(markup).equals(readFileSync(versionPath)) &&
    createHash('sha256').update(readFileSync(markup)).digest('hex') === document.versions[0].sha256);
  const xml = (file) => execFileSync('unzip', ['-p', file, 'word/document.xml'], { encoding: 'utf8' });
  const markupXml = xml(markup);
  check('скачивание с разметкой исключает закрытые обсуждения', !closedNotes.test(commentXml(markup)));
  const commentsXml = execFileSync('unzip', ['-p', markup, 'word/comments.xml'], { encoding: 'utf8' });
  check('открытая ветка вместе с ответом осталась в обоих файлах', [commentsXml,commentXml(versionPath)].every(
    xml => xml.includes('СРОК-ПО-ШАБЛОНУ') && xml.includes('ОТКРЫТЫЙ-ВОПРОС') && xml.includes('ОТКРЫТЫЙ-ОТВЕТ') && !xml.includes('&lt;p&gt;')));
  check('выгрузка с правками: Word-разметка и комментарии в файле', markupXml.includes('<w:del ') && /<w:comment [^>]*w:author="Борис Смирнов"/.test(commentsXml) || markupXml.includes('<w:del ') && commentsXml.includes('Борис Смирнов'));
  const final = (await tool('read_document', { document_id: document.id })).suggestions.length;
  if (!await a.page.isVisible('#download-final')) await a.page.click('#doc-more summary');
  await a.page.click('#download-final');
  check('по умолчанию выгружается согласованный текст', await a.page.isChecked('#export-dialog [value=agreed]'));
  const [clean] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#export-save')]);
  const cleanFile = join(dataDir, 'export-clean.docx');
  await clean.saveAs(cleanFile);
  check('чистовик без разметки правок, документ в комнате не изменился', !xml(cleanFile).includes('<w:del ') && !xml(cleanFile).includes('<w:ins ') && (await tool('read_document', { document_id: document.id })).suggestions.length === final);
  const plain = file => xml(file).replace(/<[^>]+>/gu, '');
  check('в согласованном файле только принятые условия', plain(cleanFile).includes('предварительной оплаты') &&
    !plain(cleanFile).includes('первого платежа') && plain(cleanFile).includes('30 (тридцать) календарных дней'));
  if (!await a.page.isVisible('#download-final')) await a.page.click('#doc-more summary');
  await a.page.click('#download-final');
  await a.page.check('#export-dialog [value=proposed]');
  const [proposedFile] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#export-save')]);
  const proposedPath = join(dataDir, 'proposed.docx');
  await proposedFile.saveAs(proposedPath);
  check('явный выбор всех предложений включает новый текст', plain(proposedPath).includes('первого платежа'));
  check('исходный файл не изменён', readFileSync(store.sourcePath(document.id)).equals(readFileSync(resolve('test/fixtures/contract.docx'))));
  const viewer = store.createUser({name: 'Ольга Соколова'}).user;
  store.setMember(document, viewer.id, 'viewer');
  const observer = await openPage(viewer, '/doc.html?id=' + document.id);
  await waitReady(observer.page);
  await observer.page.click('#panel-toggle');
  await observer.page.waitForSelector('#versions .version-entry');
  check('наблюдатель видит водяной знак и список без выгрузки файлов', await observer.page.locator('.viewer-mark span').first().isVisible() &&
    (await observer.page.locator('.viewer-mark').textContent()).includes(viewer.name) &&
    await observer.page.evaluate(() => ['download','download-final','share-document'].every(id => document.getElementById(id).hidden) &&
      !document.querySelector('#versions button')));
  check('у наблюдателя запрещено обычное копирование', await observer.page.evaluate(() =>
    !document.getElementById('editor').dispatchEvent(new Event('copy', {bubbles: true, cancelable: true}))));
  const delivered = a.page.locator('div.superdoc-line', {hasText:'Датой поставки считается'}).first();
  await delivered.dblclick();
  await a.page.keyboard.press('End');
  await a.page.keyboard.type(' Проверка чтения.', {delay:15});
  check('наблюдатель получает правку без зависания отправки', await until(async () =>
    (await pageText(observer.page)).includes('Проверка чтения.') &&
    await observer.page.locator('#sync-status').textContent() === 'Синхронизировано', 'чтение', 5000));

  await clickDownload(bPage);
  await bPage.waitForSelector('#download-dialog[open]');
  check('участник с правом предложений видит чужую правку и не может сохранить версию',
    await bPage.isHidden('#download-save') && await bPage.isVisible('#download-previous'));
  await sameVersion(bPage, document, 1, () => bPage.click('#download-previous'));
  await clickDownload(a.page);
  await sameVersion(a.page, document, 1, () => a.page.click('#download-previous'));
  check('выбор последней версии не записывает новые правки', document.versions.length === 1);
  await clickDownload(a.page);
  await sameVersion(a.page, document, 2, () => a.page.click('#download-save'));
  check('сохранена ровно одна новая версия с последней правкой',
    document.versions.length === 2 && plain(store.versionPath(document.id, 2)).includes('Проверка чтения.'));
  await sameVersion(bPage, document, 2, () => clickDownload(bPage));
  if (await a.page.isHidden('#versions')) await a.page.click('#panel-toggle');
  await a.page.locator('#versions .version-entry button').last().click();
  await sameVersion(a.page, document, 1, () => a.page.click('#preview-download'));
  await a.page.click('#preview-close');

  const remove = async userId => {
    const response = await a.page.request.delete(base + '/api/documents/' + document.id + '/members/' + userId);
    check('владелец отозвал доступ', response.ok());
  };
  const lostAccess = async page => {
    await page.waitForURL('**/?access=ended', {timeout: 5000});
    await page.getByRole('alert').filter({hasText:'Доступ к документу отозван'}).waitFor({timeout: 5000});
    return page.evaluate(() => !window.__superdoc && !window.__ready &&
      !document.querySelector('#editor, #download, #save-version, [contenteditable=true]') &&
      !document.body.textContent.includes('Проверка чтения.'));
  };
  const closeErrors = [];
  for (const page of [a.page, observer.page, bPage]) page.on('pageerror', error => closeErrors.push(error.message));
  // При явном отзыве не требуется новый билет, даже если API временно недоступен.
  await observer.page.route('**/collab-token', route => route.fulfill({status:503}));
  await remove(viewer.id);
  check('отзыв закрывает открытый документ наблюдателя', await lostAccess(observer.page));
  await observer.context.close();

  // Шлюз мог потерять код завершения WebSocket. После восстановления
  // канала сервер подтверждает отзыв при запросе нового билета.
  const second = await (await bPage.request.get(base + '/api/users/me')).json();
  await bPage.route('**/collab-token', async route => {
    await remove(second.id);
    await route.continue();
  }, {times:1});
  await bPage.evaluate(() => window.testRoom.close());
  check('при переподключении участник с правом предложений теряет текст и инструменты', await lostAccess(bPage));
  check('документ остаётся открыт у владельца', await a.page.evaluate(() => window.__ready) &&
    (await pageText(a.page)).includes('Проверка чтения.'));

  // ---- 9. пользователь без доступа ----
  const stranger = store.createUser({ name: 'Посторонний' }).user;
  const s = await openPage(stranger, `/doc.html?id=${document.id}`);
  const denied = await s.page.request.get(`${base}/api/documents/${document.id}`);
  check('посторонний не получает документ и видит отказ на странице', denied.status() === 404 && (await until(async () => (await pageText(s.page)).includes('Не удалось открыть документ'), 'отказ на странице')));
  const mcpDenied = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${store.createUser({ name: 'Ложный агент' }).token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  check('MCP не пускает с чужим ключом', mcpDenied.status === 401);
  await s.context.close();

  // ---- 10. периметр ----
  check('за весь прогон страницы не обращались наружу', external.size === 0, external.size ? [...external].join(', ') : 'только свой сервер');
  const afterRestart = await tool('read_document', { document_id: document.id });
  check('состояние комнаты переживает переподключения', afterRestart.comments.length >= 0 && readFileSync(join(dataDir, 'rooms', `${document.id}.bin`)).length > 0);

  const deleted = await a.page.request.delete(base + '/api/documents/' + document.id);
  check('после удаления закрывается и окно владельца', deleted.ok() && await lostAccess(a.page));
  check('вкладки закрыли редактор без исключений', closeErrors.length === 0, closeErrors.join(', '));
  await bContext.close();
  await a.context.close();
} catch (error) {
  check('сквозная проверка завершена без исключений', false, String(error?.stack ?? error).slice(0, 1000));
} finally {
  await mcp.close().catch(() => {});
  await browser.close();
  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nитог: ${results.length - failed.length} из ${results.length} проверок пройдено`);
  console.log(`# tests ${results.length}\n# fail ${failed.length}`);
  if (process.env.KEEP_E2E_DATA) console.log(`данные прогона: ${dataDir}`); else rmSync(dataDir, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}
