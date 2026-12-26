// Длительная проверка только на синтетических документах во временном каталоге.
// По умолчанию один цикл. Для непрерывного прогона задайте PIR_TEST_HOURS=72.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createApp} from '../server/index.mjs';

const duration = Number(process.env.PIR_TEST_HOURS ?? 0) * 3600000;
assert.ok(Number.isFinite(duration) && duration >= 0);
const dir = mkdtempSync(join(tmpdir(), 'pir-doc-load-'));
const env = {PIR_DOC_HOST: '127.0.0.1', PIR_DOC_PORT: '0', PIR_DOC_DATA: dir};
const app = createApp({env, log: () => {}});
const {store, agent, auth} = app;
const ownerId = store.createUser({name: 'Испытатель'}).user.id;
const xml = file => execFileSync('unzip', ['-p', file, 'word/document.xml'], {encoding: 'utf8', maxBuffer: 16000000});
const start = Date.now();
const interval = 15 * 60 * 1000;
let cycles = 0;
let maxGapMs = 0;
let previous = start;
const report = (event, data = {}) => {
  const {rss, heapUsed} = process.memoryUsage();
  // SDK работает в отдельном процессе. Запрашиваем только числовые метрики.
  const childrenRss = execFileSync('ps', ['-axo', 'ppid=,rss='], {encoding: 'utf8'}).trim().split('\n')
    .map(line => line.trim().split(/\s+/u).map(Number))
    .reduce((sum, [parent, kb]) => parent === process.pid ? sum + kb * 1024 : sum, 0);
  console.log(JSON.stringify({event, time: new Date().toISOString(), elapsedMs: Date.now() - start,
    pid: process.pid, cycles, maxGapMs, rss, childrenRss, heapUsed, ...data}));
};

// Дополняем исходный тестовый пакет взаимосвязанными частями Word.
function complexFixture() {
  const file = join(dir, 'complex.docx');
  copyFileSync(resolve('test/fixtures/contract.docx'), file);
  const read = part => execFileSync('unzip', ['-p', file, part], {encoding: 'utf8'});
  const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const p = text => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
  const entries = {};
  let types = read('\\[Content_Types\\].xml');
  let refs = '';
  let rels = read('word/_rels/document.xml.rels');
  const link = (id, type, path) => {
    rels = rels.replace('</Relationships>', `<Relationship Id="${id}" Type="${rel}/${type}" Target="${path}"/></Relationships>`);
  };
  for (const [kind, tag] of [['header','hdr'], ['footer','ftr']]) {
    const name = kind + '1.xml';
    const id = 'r' + kind;
    link(id, kind, name);
    refs += `<w:${kind}Reference w:type="default" r:id="${id}"/>`;
    types = types.replace('</Types>', `<Override PartName="/word/${name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`);
    entries['word/' + name] = `<w:${tag} xmlns:w="${main}">${p('Колонтитул ' + tag)}</w:${tag}>`;
  }
  link('rLogo', 'image', 'media/mark.png');
  entries['word/media/mark.png'] = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  entries['word/_rels/document.xml.rels'] = rels;
  entries['[Content_Types].xml'] = types;
  entries['word/footnotes.xml'] = read('word/footnotes.xml').replace('</w:footnotes>',
    '<w:footnote w:id="1">' + p('Условия сноски') + '</w:footnote></w:footnotes>');
  const drawing = '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="190500" cy="190500"/><wp:docPr id="1" name="Знак"/>' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="mark.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="190500" cy="190500"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const table = '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
    Array.from({length: 40}, (_, i) => '<w:tr><w:tc>' + p('Позиция ' + (i + 1)) + '</w:tc><w:tc>' + p('Описание позиции') + '</w:tc></w:tr>').join('') + '</w:tbl>';
  const list = [0, 1, 2].map(n => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${n}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Уровень ${n}</w:t></w:r></w:p>`).join('');
  entries['word/document.xml'] = xml(file).replace('<w:body>', '<w:body>' + drawing + list + table +
    '<w:p><w:r><w:t>Примечание</w:t><w:footnoteReference w:id="1"/></w:r></w:p>').replace(/<w:sectPr[^>]*>/u, value => value + refs);
  for (const [key, data] of Object.entries(entries)) {
    if (key.includes('/')) mkdirSync(join(dir, key.slice(0, key.lastIndexOf('/'))), {recursive: true});
    writeFileSync(join(dir, key), data);
  }
  execFileSync('zip', ['-q', file, ...Object.keys(entries)], {cwd: dir});
  return file;
}

async function complexCycle(browser) {
  const start = Date.now();
  const doc = await load(complexFixture());
  const base = 'http://127.0.0.1:' + app.config.port;
  const count = Number(process.env.PIR_PARTICIPANTS ?? 4);
  assert.ok(Number.isInteger(count) && count >= 2 && count <= 32);
  const contexts = [];
  try {
    const pages = await Promise.all(Array.from({length: count}, async (_, i) => {
      const user = store.createUser({name: 'Сотрудник ' + i}).user;
      store.setMember(doc, user.id, 'editor');
      const context = await browser.newContext();
      contexts.push(context);
      await context.addCookies([{name: 'pir_doc_session', value: auth.issueSession(user.id), url: base, httpOnly: true}]);
      const page = await context.newPage();
      await page.goto(base + '/doc.html?id=' + doc.id);
      await page.waitForFunction(() => window.__ready, null, {timeout: 90000});
      return page;
    }));
    const ready = Date.now();
    await agent.suggestReplace(doc, {find: 'Позиция 40', replace: 'Итоговая позиция', comment: 'Проверка ячейки'});
    await Promise.all(pages.map(page => page.waitForFunction(() =>
      window.__superdoc.activeEditor.doc.trackChanges.list({}).total === 1, null, {timeout: 30000})));
    const synced = Date.now();
    const file = await agent.snapshot(doc.id, dir);
    const part = name => execFileSync('unzip', ['-p', file, 'word/' + name + '.xml'], {encoding: 'utf8'});
    const body = xml(file);
    const rows = text => text.match(/<w:tr[ >]/gu)?.length ?? 0;
    assert.equal(rows(body), 40 + rows(xml(resolve('test/fixtures/contract.docx'))));
    assert.ok(body.includes('Итоговая позиция') && body.includes('w:drawing') && body.includes('w:footnoteReference'));
    assert.ok(part('footnotes').includes('Условия сноски'));
    assert.ok(part('header1').includes('Колонтитул hdr') && part('footer1').includes('Колонтитул ftr'));
    assert.ok(execFileSync('unzip', ['-p', file, 'word/media/*.png']).length > 0);
    for (const n of [0,1,2]) assert.ok(body.includes(`w:ilvl w:val="${n}"`));
    const copy = await load(file);
    const result = await agent.read(copy);
    assert.ok(result.text.includes('Итоговая позиция') && result.comments.some(c => c.text === 'Проверка ячейки'));
    report('complex', {participants: count, openMs: ready - start, syncMs: synced - ready, exportAndRestoreMs: Date.now() - synced});
    await agent.release(copy.id);
    store.deleteDocument(copy);
    rmSync(file);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
    await agent.release(doc.id);
    store.deleteDocument(doc);
  }
}

function generate(size) {
  const file = join(dir, size + '.docx');
  copyFileSync(resolve('test/fixtures/contract.docx'), file);
  const template = xml(file);
  const body = [];
  for (let n = 1; n <= size; n++) {
    const br = n > 1 ? '<w:r><w:br w:type="page"/></w:r>' : '';
    body.push('<w:p>' + br + '<w:r><w:t>Приложение номер ' + n + ' к пробному договору</w:t></w:r></w:p>');
    for (let i = 1; i <= 6; i++) {
      body.push('<w:p><w:r><w:t>' + n + '.' + i + '. Стороны обязуются согласовать порядок передачи документов в письменной форме. Уполномоченные представители сторон фиксируют замечания в акте. Условия настоящего приложения действуют до исполнения обязательств.</w:t></w:r></w:p>');
    }
  }
  writeFileSync(join(dir, 'word/document.xml'), template.slice(0, template.indexOf('<w:body>') + 8) +
    body.join('') + template.slice(template.indexOf('<w:sectPr')));
  execFileSync('zip', ['-q', file, 'word/document.xml'], {cwd: dir});
  return file;
}

async function load(file) {
  const doc = store.createDocument({title: 'Испытание', ownerId, tempDocx: file});
  await agent.seed(doc);
  store.setMember(doc, 'agent', 'suggester');
  return doc;
}

async function cycle(size, browser) {
  const begin = Date.now();
  const doc = await load(join(dir, size + '.docx'));
  const opened = Date.now();
  const find = 'номер ' + size + ' к пробному договору';
  const replace = 'номер ' + size + ' к новому соглашению';
  const comment = 'Исправлена ссылка в конце документа';
  await agent.suggestReplace(doc, {find, replace, comment});
  const state = await agent.read(doc);
  assert.equal(state.suggestions.length, 1);
  assert.ok(state.text.includes(replace));
  const edited = Date.now();
  if (browser) {
    const url = 'http://127.0.0.1:' + app.config.port;
    const context = await browser.newContext();
    try {
      await context.addCookies([{name: 'pir_doc_session', value: auth.issueSession(ownerId), url, httpOnly: true}]);
      const page = await context.newPage();
      await page.goto(url + '/doc.html?id=' + doc.id);
      await page.waitForFunction(() => window.__ready && window.__superdoc.activeEditor.doc.trackChanges.list({}).total === 1,
        null, {timeout: 120000});
      await page.click('#next-change');
      await page.waitForFunction(() => document.body.innerText.includes('новому соглашению'), null, {timeout: 30000});
    } finally { await context.close(); }
  }
  const viewed = Date.now();
  const file = await agent.snapshot(doc.id, dir);
  const body = xml(file);
  assert.equal(body.match(/<w:ins /gu)?.length, 1);
  assert.equal(body.match(/<w:del /gu)?.length, 1);
  assert.equal(body.match(/<w:br [^>]*w:type="page"/gu)?.length, size - 1);
  await agent.release(doc.id);
  const reopened = await agent.read(doc);
  assert.equal(reopened.text, state.text);
  const imported = await load(file);
  const copy = await agent.read(imported);
  assert.equal(copy.text, state.text);
  assert.equal(copy.suggestions.length, 1);
  assert.ok(copy.comments.some(c => c.text === comment));
  for (const item of [doc, imported]) {
    await agent.release(item.id);
    store.deleteDocument(item);
  }
  rmSync(file);
  report('sample', {pages: size, textLength: copy.text.length, importMs: opened - begin, editMs: edited - opened,
    browserMs: browser ? viewed - edited : null, exportAndRestoreMs: Date.now() - viewed});
}

try {
  await app.listen();
  report('start', {duration, interval});
  mkdirSync(join(dir, 'word'));
  const sizes = process.env.PIR_COMPLEX_ONLY === '1' ? [] : [100, 300, 500];
  for (const size of sizes) generate(size);
  for (;;) {
    const now = Date.now();
    maxGapMs = Math.max(maxGapMs, now - previous);
    previous = now;
    const last = now - start >= duration;
    const browser = !cycles || last ? await chromium.launch({headless: true, executablePath:
      (process.env.PIR_DOC_CHROME ?? process.env.SVOD_CHROME) ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium')}) : null;
    try {
      if (browser) await complexCycle(browser);
      for (const size of sizes) await cycle(size, browser);
    } finally { await browser?.close(); }
    cycles++;
    report('cycle');
    if (last) break;
    await delay(Math.max(0, Math.min(interval - (Date.now() - now), start + duration - Date.now())));
  }
  assert.ok(maxGapMs < interval * 2, 'Перерыв между проверками превысил два интервала. Проверьте сон компьютера.');
  report('passed');
} catch (error) {
  report('failed', {reason: error.name, code: error.code});
  throw error;
} finally {
  await app.close();
  rmSync(dir, {recursive: true, force: true});
}
