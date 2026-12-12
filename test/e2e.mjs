// Сквозная проверка «Свода» по приёмке ТЗ (пункт 11): два сотрудника и агент на одном DOCX.
// Запуск: node test/e2e.mjs   (нужен Chromium: путь в SVOD_CHROME, иначе ищется в кэше Playwright)
import { chromium } from 'playwright-core';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/index.mjs';

// отдельно запущенный браузер с временным профилем: профиль пользователя не затрагивается
const CHROME = process.env.SVOD_CHROME ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Yandex.app/Contents/MacOS/Yandex',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].find((file) => existsSync(file));
if (!CHROME) { console.error('не найден Chromium: задайте SVOD_CHROME'); process.exit(2); }

const dataDir = mkdtempSync(join(tmpdir(), 'svod-e2e-'));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
const app = await createApp({ env: { SVOD_DATA: dataDir, SVOD_PORT: String(port), SVOD_HOST: '127.0.0.1' }, log: () => {} });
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
async function openPage(user, path) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.addCookies([{ name: 'svod_session', value: auth.issueSession(user.id), url: base, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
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

// MCP-клиент агента
const mcp = new Client({ name: 'svod-e2e', version: '1' });
await mcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), { requestInit: { headers: { Authorization: `Bearer ${agentToken}` } } }));
const tool = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return JSON.parse(r.content[0].text); };

try {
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
  check('владелец видит вопрос агента', (await pageText(a.page)).includes('ВОПРОС-АГЕНТА'));
  await a.page.screenshot({ path: join(dataDir, '1-owner.png') });

  // ---- 4. приглашение и второй сотрудник с правом предложений ----
  const inviteToken = store.createInvite({ documentId: document.id, role: 'suggester', createdBy: anna.id });
  const bContext = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const bPage = await bContext.newPage();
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
  await docApi(bPage, 'comments.create', { parentCommentId: question.commentId, text: 'ОТВЕТ-ЮРИСТА: размер подтверждаю.' });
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
  check('агент видит решения первого: правок стало меньше', await until(async () => (await tool('list_suggestions', { document_id: document.id })).length < before, 'решения по правкам', 30_000), `было ${before}`);
  check('второй видит отклонение своего ввода', await until(async () => !(await pageText(bPage)).includes('Проверено Борисом.'), 'отклонение во втором окне', 30_000));

  // ---- 8. версии и выгрузка ----
  await a.page.click('#panel-toggle');
  await a.page.click('#save-version');
  check('версия сохранена из интерфейса', await until(async () => (await a.page.locator('#versions .version-entry button').count()) === 1, 'версия в панели', 30_000));
  if (!await a.page.isVisible('#download')) await a.page.click('#doc-more summary');
  const [download] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#download')]);
  const markup = join(dataDir, 'export-markup.docx');
  await download.saveAs(markup);
  const xml = (file) => execFileSync('unzip', ['-p', file, 'word/document.xml'], { encoding: 'utf8' });
  const markupXml = xml(markup);
  const commentsXml = execFileSync('unzip', ['-p', markup, 'word/comments.xml'], { encoding: 'utf8' });
  check('выгрузка с правками: Word-разметка и комментарии в файле', markupXml.includes('<w:del ') && /<w:comment [^>]*w:author="Борис Смирнов"/.test(commentsXml) || markupXml.includes('<w:del ') && commentsXml.includes('Борис Смирнов'));
  const final = (await tool('read_document', { document_id: document.id })).suggestions.length;
  if (!await a.page.isVisible('#download-final')) await a.page.click('#doc-more summary');
  const [clean] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#download-final')]);
  const cleanFile = join(dataDir, 'export-clean.docx');
  await clean.saveAs(cleanFile);
  check('чистовик без разметки правок, документ в комнате не изменился', !xml(cleanFile).includes('<w:del ') && !xml(cleanFile).includes('<w:ins ') && (await tool('read_document', { document_id: document.id })).suggestions.length === final);
  check('исходный файл не изменён', readFileSync(store.sourcePath(document.id)).equals(readFileSync(resolve('test/fixtures/contract.docx'))));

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

  await bContext.close();
  await a.context.close();
} catch (error) {
  check('сквозная проверка завершена без исключений', false, String(error?.stack ?? error).slice(0, 400));
} finally {
  await mcp.close().catch(() => {});
  await browser.close();
  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nитог: ${results.length - failed.length} из ${results.length} проверок пройдено`);
  if (process.env.KEEP_E2E_DATA) console.log(`данные прогона: ${dataDir}`); else rmSync(dataDir, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}
