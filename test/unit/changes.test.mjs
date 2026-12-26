import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Editor} from 'superdoc/super-editor';
import {proposeChange} from '../../server/changes.mjs';

test('замена в абзаце с разным оформлением, защита от наложения правок', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pir-doc-runs-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'mixed.docx');
  copyFileSync(new URL('../fixtures/contract.docx', import.meta.url), file);
  const original = '10 (десяти) рабочих дней';
  const text = '30 (тридцать) календарных дней';
  const part = 'word/document.xml';
  const xml = execFileSync('unzip', ['-p', file, part], {encoding: 'utf8'});
  mkdirSync(join(dir, 'word'));
  writeFileSync(join(dir, part), xml.replace(original,
    '10</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> (десяти) </w:t></w:r><w:r><w:t>рабочих дней'));
  execFileSync('zip', ['-q', file, part], {cwd: dir});
  const editor = await Editor.open(readFileSync(file), {
    telemetry: {enabled: false}, user: {name: 'Юрист', email: 'test@pir-doc.local'}, documentMode: 'suggesting',
  });
  t.after(() => editor.destroy());
  const api = editor.doc;
  const find = pattern => api.query.match({select: {type: 'text', pattern, mode: 'contains'}}).items[0].target;
  const target = find(original);
  const before = editor.state.doc;
  assert.throws(() => proposeChange(editor, {target, original, text: original}), /не изменился/);
  assert.throws(() => proposeChange(editor, {target, original, text: '1\n2'}), /абзаце/);
  assert.throws(() => proposeChange(editor, {target, original: 'другая редакция', text}), /точный текст/);
  assert.equal(editor.state.doc, before);
  proposeChange(editor, {target, original, text});
  const changes = () => api.trackChanges.list({}).items;
  assert.deepEqual(changes().map(item => item.type), ['replacement']);
  const edited = editor.state.doc;
  assert.throws(() => proposeChange(editor, {target: find(text), original: text, text: 'иной срок'}), /правку|точный текст/);
  assert.equal(editor.state.doc, edited);
  api.trackChanges.decide({decision: 'reject', target: {kind: 'id', id: changes()[0].id}}, {changeMode: 'direct'});
  assert.deepEqual(changes(), []);
  assert.ok(api.getText({}).includes(original));
  assert.ok(!api.getText({}).includes(text));
});

test('Чистовик сохраняет согласованный срок до решения по предложению', async t => {
  const {exportAgreed} = await import('../../server/changes.mjs');
  const data = readFileSync(new URL('../fixtures/contract.docx', import.meta.url));
  const options = {telemetry: {enabled: false}, user: {name: 'Юрист', email: 'test@pir-doc.local'}};
  const source = await Editor.open(data, options);
  t.after(() => source.destroy());
  const original = '10 (десяти) рабочих дней';
  const text = '30 (тридцать) календарных дней';
  const target = source.doc.query.match({select: {type: 'text', pattern: original, mode: 'contains'}}).items[0].target;
  proposeChange(source, {target, original, text});
  assert.equal(source.doc.trackChanges.list({}).total, 1);
  const bytes = await source.exportDocx({isFinalDoc: false});
  assert.equal(typeof exportAgreed, 'function', 'Нужен безопасный экспорт копии без несогласованных условий');
  const agreed = await Editor.open(await exportAgreed(bytes, Editor), options);
  t.after(() => agreed.destroy());
  assert.equal(agreed.doc.trackChanges.list({}).total, 0);
  assert.ok(agreed.doc.getText({}).includes(original));
  assert.ok(!agreed.doc.getText({}).includes(text));
  assert.equal(source.doc.trackChanges.list({}).total, 1);
});

test('Русские названия встроенных стилей сохраняют пользовательский словарь', async () => {
  const {styleLabel} = await import('../../web/superdoc-ru.js');
  assert.equal(styleLabel('Heading 2'), 'Заголовок 2');
  assert.equal(styleLabel('Body Text'), 'Основной текст');
  assert.equal(styleLabel('Договор — реквизиты'), 'Договор — реквизиты');
});
