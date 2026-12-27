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

test('Выдача DOCX удаляет закрытые, осиротевшие и пустые записи без повреждения открытой ветки', async () => {
  const {exportComments} = await import('../../server/export.mjs');
  const {zipSync,unzipSync,strToU8,strFromU8} = await import('fflate');
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
  const base = {
    '[Content_Types].xml': strToU8('<Types><Override PartName="/word/comments.xml"/></Types>'),
    'word/_rels/document.xml.rels':strToU8('<Relationships><Relationship Target="comments.xml"/></Relationships>'),
    'word/document.xml':strToU8('<w:document '+ns+'><w:commentReference w:id="0"/><w:commentReference w:id="3"/></w:document>'),
    'word/commentsExtended.xml':strToU8('<w15:commentsEx '+ns+'><w15:commentEx w15:paraId="0" w15:done="1"/><w15:commentEx w15:paraId="1" w15:paraIdParent="0"/></w15:commentsEx>'),
  };
  const doc = texts => unzipSync(exportComments(zipSync({...base, 'word/comments.xml':strToU8('<w:comments '+ns+'>'+
    texts.map((text,i)=>'<w:comment w:id="'+i+'"><w:p w14:paraId="'+i+'"><w:r><w:t>'+text+'</w:t></w:r></w:p></w:comment>').join('')+'</w:comments>')})));
  const closed = ['закрыт','ответ','потерян'];
  const mixed = doc([...closed,'&lt;p&gt;оставить&lt;/p&gt;']);
  const xml = strFromU8(mixed['word/comments.xml']);
  assert.match(xml,/>оставить</);
  assert.doesNotMatch(xml,/закрыт|ответ|потерян|&lt;p&gt;/);
  assert.doesNotMatch(strFromU8(mixed['word/document.xml']),/w:id="0"/);
  const clean = doc(closed);
  assert.ok(!Object.keys(clean).some(name=>name.startsWith('word/comments')));
  for (const data of Object.values(clean)) assert.doesNotMatch(strFromU8(data),/commentReference|comments.xml/);
});
