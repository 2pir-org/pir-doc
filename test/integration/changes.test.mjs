import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createApp} from '../../server/index.mjs';

const find = '10 (десяти) рабочих дней';
const replace = '30 (тридцать) календарных дней';
const comment = 'Срок по приложению к договору.';
const xml = (file, part) => execFileSync('unzip', ['-p', file, 'word/' + part + '.xml'], {encoding: 'utf8'});

test('Одна замена срока — одно решение', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pir-doc-change-'));
  const app = createApp({env: {PIR_DOC_DATA: dir, PIR_DOC_PORT: '0'}, log: () => {}});
  const {store, agent} = app;
  t.after(async () => {
    await agent.dispose();
    await app.close();
    rmSync(dir, {recursive: true, force: true});
  });
  await app.listen();
  const ownerId = store.createUser({name: 'Юрист'}).user.id;
  async function load(tempDocx) {
    const document = store.createDocument({title: 'Срок поставки', ownerId, tempDocx});
    await agent.seed(document);
    store.setMember(document, 'agent', 'suggester');
    return document;
  }
  const scoped = await load(resolve('test/fixtures/contract.docx'));
  const word = 'Поставщик';
  const matches = await agent.find(scoped, word);
  assert.ok(matches.length > 1);
  const {blockId, start} = matches[1];
  await assert.rejects(agent.suggestReplace(scoped, {find: word, replace: 'Исполнитель'}), /несколько раз/);
  await assert.rejects(agent.suggestReplace(scoped, {find: word, replace: 'Исполнитель', blockId, start: start + 1}), /Позиция/);
  const selected = await agent.suggestReplace(scoped, {find: word, replace: 'Исполнитель', blockId, start});
  assert.equal(selected.blockId, blockId);
  assert.equal((await agent.read(scoped)).text.match(/Исполнитель/gu).length, 1);

  const multi = await load(resolve('test/fixtures/contract.docx'));
  const paragraphs = (await agent.read(multi)).text.split('\n').filter(line => /^2\.[12]\./u.test(line.trim())).map(s => s.trim());
  assert.equal(paragraphs.length, 2);
  const old = paragraphs.join('\n');
  const next = old.replace(find, replace).replace('Датой поставки', 'Днём поставки');
  await assert.rejects(agent.suggestReplace(multi, {find: old, replace: next + '\nлишняя строка'}), /число абзацев/);
  assert.equal((await agent.read(multi)).suggestions.length, 0);
  const grouped = await agent.suggestReplace(multi, {find: old, replace: next, comment});
  const edited = await agent.read(multi);
  assert.equal(grouped.changeIds.length, 2);
  assert.deepEqual(new Set(edited.suggestions.map(s => s.id)), new Set(grouped.changeIds));
  assert.ok(edited.text.includes('Днём поставки') && edited.text.includes(replace));
  assert.ok(edited.comments.some(c => c.text === comment && c.changeId === grouped.changeId));

  const concurrent = await load(resolve('test/fixtures/contract.docx'));
  const change = app.rooms.changeAsAgent.bind(app.rooms);
  let attempts = 0;
  app.rooms.changeAsAgent = (id, prepare) => change(id, async draft => {
    const result = await prepare(draft);
    if (++attempts === 1) {
      await agent.suggestReplace(concurrent, {find: 'Датой поставки', replace: 'Днём поставки'});
    }
    return result;
  });
  await agent.suggestReplace(concurrent, {find, replace});
  app.rooms.changeAsAgent = change;
  const combined = await agent.read(concurrent);
  assert.equal(combined.suggestions.length, 2);
  assert.ok(combined.text.includes(replace) && combined.text.includes('Днём поставки'));

  const conflict = await load(resolve('test/fixtures/contract.docx'));
  attempts = 0;
  app.rooms.changeAsAgent = (id, prepare) => change(id, async draft => {
    const result = await prepare(draft);
    if (++attempts === 1) {
      await agent.suggestReplace(conflict, {find: 'предварительной оплаты', replace: 'первого платежа'});
    }
    return result;
  });
  await assert.rejects(agent.suggestReplace(conflict, {find, replace}), /Целевой пункт изменился/);
  app.rooms.changeAsAgent = change;
  const preserved = await agent.read(conflict);
  assert.equal(preserved.suggestions.length, 1);
  assert.ok(preserved.text.includes(find) && preserved.text.includes('первого платежа'));

  const draft = await load(resolve('test/fixtures/contract.docx'));
  const result = await agent.suggestReplace(draft, {find, replace, comment});
  const state = await agent.read(draft);
  assert.equal(state.suggestions.length, 1, 'Нельзя отдельно согласовать цифру, пропись и вид дней');
  assert.equal(state.suggestions[0].author, app.config.agentName);
  assert.ok(state.comments.some(c => c.id === result.commentId && c.text === comment));
  assert.ok(state.text.includes('в течение ' + replace + ' с даты'));
  const file = await agent.snapshot(draft.id, dir);
  const body = xml(file, 'document');
  assert.equal(body.match(/<w:ins /g)?.length, 1);
  assert.equal(body.match(/<w:del /g)?.length, 1);
  assert.ok(xml(file, 'comments').includes(comment));
  for (const [decision, phrase] of [['accept', replace], ['reject', find]]) {
    const imported = await load(file);
    const reopened = await agent.read(imported);
    assert.equal(reopened.suggestions.length, 1);
    assert.ok(reopened.comments.some(c => c.text === comment), 'Пояснение доступно до принятия решения');
    const doc = await agent.ensureRoom(imported);
    await doc.trackChanges.decide({decision, changeMode: 'direct', target: {kind: 'id', id: reopened.suggestions[0].id}});
    const final = await agent.read(imported);
    assert.equal(final.suggestions.length, 0);
    assert.ok(final.text.includes('в течение ' + phrase + ' с даты'));
    assert.ok(!final.text.includes('30 (десяти)'));
  }
});
