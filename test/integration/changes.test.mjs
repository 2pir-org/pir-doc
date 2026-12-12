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
  const app = createApp({env: {SVOD_DATA: dir, SVOD_PORT: '0'}, log: () => {}});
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
