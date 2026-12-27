import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');

test('Для самостоятельного запуска и подключения к порталу собирается одна программа', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'pir-doc');
  assert.equal(pkg.license, 'AGPL-3.0-only');
  for (const dir of ['server', 'web']) {
    for (const file of readdirSync(new URL('../../' + dir, import.meta.url))) {
      if (!/\.(?:m?js|html)$/.test(file)) continue;
      assert.doesNotMatch(read(dir + '/' + file), /@paralegal\/|\/paralegal-plugins\/|paralegal-document-|paralegal:|\.ownerDocument\b/, file);
    }
  }
  for (const file of ['web/index.html', 'web/doc.html']) {
    assert.match(read(file), /license[.]txt/);
    assert.match(read(file), /<a [^>]+href="\.\/pir-doc-source\.tar\.gz"[^>]+>Исходный код πR Doc<\/a>/);
  }
  assert.match(pkg.scripts.build, /release\.py/);
  assert.match(read('Dockerfile'), /RUN npm run build/);
});

test('поиск в документе возвращает вхождения за первой сотней и проверяет номер пункта', async t => {
  const {Editor} = await import('superdoc/super-editor');
  const {AgentBridge} = await import('../../server/agent.mjs');
  const {findConfirmedQuote} = await import('../../web/contract-review.js');
  const word = await Editor.open(readFileSync(new URL('../fixtures/contract.docx', import.meta.url)), {telemetry:{enabled:false}});
  t.after(() => word.destroy());
  const bridge = new AgentBridge({});
  bridge.ensureRoom = async () => word.doc;
  const found = await bridge.find({}, 'а');
  assert.equal(found.length, 108);
  assert.notDeepEqual(found[100],found[0]);
  const clauses = [];
  word.state.doc.descendants(node => {
    if (node.isTextblock && /^2[.][12][.]/u.test(node.textContent)) clauses.push(node.textContent);
  });
  const quotation = clauses.join('\n');
  assert.equal(findConfirmedQuote(word, quotation, '2.1').blocks.length, 2);
  assert.throws(() => findConfirmedQuote(word, quotation, '7.7'));
});

test('применение замечания проверяет номер, текст и однозначность найденного пункта', async () => {
  const {findConfirmedQuote} = await import('../../web/contract-review.js');
  const sentence = 'Срок доставки три дня.';
  const find = lines => findConfirmedQuote({
    state: {doc: {descendants(fn) {
      lines.forEach((textContent,i) => fn({textContent,isTextblock:true,attrs:{paraId:'p'+i}}));
    }}},
    doc: {query:{match: ({within}) => ({total:1,evaluatedRevision:'v3',items:[{target:{start:{blockId:within.nodeId}}}]})}},
  }, sentence, '3.2');
  const first = '3.2) ' + sentence;
  const selected = find([first, '5.1. ' + sentence]);
  assert.equal(selected.item.target.start.blockId,'p0');
  assert.equal(selected.revision,'v3');
  assert.throws(() => find([first + ' Дополнение.']), /изменился/);
  assert.throws(() => find([first, first]), /несколько/);
});

test('на узком экране доступно сохранение версии и подгонка листа', () => {
  const page = read('web/doc.html'), code = read('web/doc.js');
  assert.ok(page.includes('id="doc-more"') && page.indexOf('id="save-version"') < page.indexOf('id="doc-more"'));
  for (const width of [760,880]) assert.ok(code.includes("matchMedia('(max-width: " + width + "px)')"));
  assert.ok(code.includes("event.key === 'Escape'") && code.includes("fitSheet.addEventListener('change'"));
  assert.ok(read('web/style.css').includes('.doc-actions'));
  for (const label of ['aria-label="Обсудить"','aria-label="Версии и участники"','<svg','doc-action-icon']) assert.ok(page.includes(label));
});
