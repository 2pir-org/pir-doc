// Сохранение через API должно оставлять только исходный DOCX и явные версии.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { createApp } from '../../server/index.mjs';

test('рабочие копии SDK не переживают сохранение, ошибку и удаление', async t => {
  const data = mkdtempSync(join(tmpdir(), 'pir-doc-storage-'));
  const state = join(data, '.superdoc-cli', 'state', 'v1');
  let app;
  const previous = process.env.SUPERDOC_CLI_STATE_DIR;
  process.env.SUPERDOC_CLI_STATE_DIR = state;
  t.after(async () => {
    await app?.close();
    if (previous === undefined) delete process.env.SUPERDOC_CLI_STATE_DIR;
    else process.env.SUPERDOC_CLI_STATE_DIR = previous;
    rmSync(data, {recursive:true, force:true});
  });
  const start = async () => {
    const server = createApp({env:{PIR_DOC_DATA:data, PIR_DOC_PORT:'0', PIR_DOC_HOST:'127.0.0.1'}, log:() => {}});
    await server.listen();
    return server;
  };
  app = await start();
  const owner = app.store.createUser({name:'Анна'}).user;
  const doc = app.store.createDocument({title:'Контроль', ownerId:owner.id,
    tempDocx:new URL('../fixtures/contract.docx', import.meta.url)});
  await app.agent.seed(doc);
  const files = () => readdirSync(data, {recursive:true}).filter(path => path.endsWith('.docx')).sort();
  const endpoint = 'http://127.0.0.1:' + app.config.port + '/api/documents/' + doc.id;
  const headers = {cookie:'pir_doc_session=' + app.auth.issueSession(owner.id), 'content-type':'application/json'};
  const saved = await fetch(endpoint + '/versions', {method:'POST', headers, body:'{}'});
  assert.equal(saved.status, 200);
  const version = await saved.json();
  assert.equal(version.n, 1);
  const file = app.store.versionPath(doc.id, 1);
  const bytes = readFileSync(file);
  const custom = strFromU8(unzipSync(bytes)['docProps/custom.xml']);
  const webVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url))).dependencies.superdoc;
  assert.equal(custom.match(/name="SuperdocVersion"[^>]*><[^>]+>([^<]+)/u)?.[1], webVersion,
    'SDK обязан сохранять DOCX тем же движком, который использует браузер');
  const getVersion = () => fetch(endpoint + '/versions/1.docx', {headers});
  const received = Buffer.from(await (await getVersion()).arrayBuffer());
  assert.deepEqual(received, bytes);
  assert.equal(createHash('sha256').update(received).digest('hex'), version.sha256);
  const current = async () => (await (await fetch(endpoint, {headers})).json()).currentVersion;
  assert.equal(await current(), 1);
  const broken = Buffer.from(bytes);
  broken[5] ^= 1;
  writeFileSync(file, broken);
  try { assert.equal((await getVersion()).status, 409, 'повреждённая версия не выдаётся'); }
  finally { writeFileSync(file, bytes); }
  const checkpoint = app.rooms.versionCheckpoint(doc);
  app.store.setMember(doc, 'agent', 'suggester');
  await app.rooms.changeAsAgent(doc.id, async room => {
    room.getMap('save-barriers').set('test', true);
    room.getMap('save-barriers').delete('test');
  });
  assert.equal(await current(), 1, 'служебный обмен не меняет редакцию');
  await app.rooms.changeAsAgent(doc.id, async room => {
    const body = room.getXmlFragment('supereditor');
    body.delete(body.length - 1, 1);
  });
  assert.equal(checkpoint(), false, 'правка во время экспорта не должна считаться сохранённой');
  assert.equal(await current(), null, 'чистое удаление отличает редакцию от версии');
  assert.deepEqual(Buffer.from(await (await getVersion()).arrayBuffer()), bytes);
  const expected = ['source.docx', 'v-0001.docx'].map(name => join('files', doc.id, name));
  assert.deepEqual(files(), expected);
  await assert.rejects(app.agent.snapshot(doc.id, app.store.sourcePath(doc.id), owner));
  assert.deepEqual(files(), expected);
  // Ошибка после успешной записи не должна оставлять снимок у вызывающего кода.
  const failed = t.mock.method(app.agent, 'connectClient', async () => {
    const state = mkdtempSync(join(data, '.pir-doc-sdk-'));
    const session = {
      async save({out}) { copyFileSync(app.store.sourcePath(doc.id), out); },
      async close() { throw new Error('Сеанс оборван после записи'); },
    };
    return {state, client:{open:async () => session}, dispose:async () => rmSync(state, {recursive:true})};
  });
  await assert.rejects(app.agent.snapshot(doc.id, data, owner), /оборван после записи/);
  failed.mock.restore();
  assert.deepEqual(files(), expected);
  assert.equal((await fetch(endpoint, {method:'DELETE', headers})).status, 204);
  assert.deepEqual(files(), []);
  await app.close();
  app = null;

  // Старый выпуск оставлял снимки даже после удаления записи документа.
  const contexts = join(state, 'contexts');
  const legacy = (contextId, overrides = {}) => {
    const dir = join(contexts, contextId);
    mkdirSync(dir, {recursive:true});
    const workingDocPath = join(dir, 'working.docx');
    writeFileSync(workingDocPath, 'Текст документа');
    writeFileSync(join(dir, 'original.docx'), '');
    writeFileSync(join(dir, 'metadata.json'), JSON.stringify({
      contextId, workingDocPath, sourcePath:join(data, randomUUID() + '.docx'), dirty:false, sessionType:'collab',
      collaboration:{providerType:'hocuspocus', documentId:doc.id, tokenEnv:'PIR_DOC_ROOM_TOKEN'}, ...overrides,
    }));
    return dir;
  };
  const obsolete = legacy('blank-a12345');
  const other = legacy('blank-a12346', {sourcePath:join(data, 'other.docx')});
  const dirty = legacy('blank-a12347', {dirty:true});
  const foreign = legacy('blank-a12348', {collaboration:{providerType:'hocuspocus',documentId:doc.id}});
  const locked = legacy('blank-a12349');
  mkdirSync(join(locked, 'lock'));
  const link = join(contexts, 'blank-a12350');
  symlinkSync(other, link, 'dir');
  const abandoned = mkdtempSync(join(data, '.pir-doc-sdk-'));
  writeFileSync(join(abandoned, '.pir-doc-owner'), String(process.pid));
  writeFileSync(join(abandoned, 'version.docx'), 'Прерванная запись');
  const live = mkdtempSync(join(data, '.pir-doc-sdk-'));
  writeFileSync(join(live, '.pir-doc-owner'), String(process.ppid));
  const unknown = mkdtempSync(join(data, '.pir-doc-sdk-'));
  app = await start();
  assert.ok(!existsSync(abandoned) && existsSync(live) && existsSync(unknown));
  assert.ok(!existsSync(obsolete));
  for (const dir of [other, dirty, foreign, locked, link]) assert.ok(existsSync(join(dir, 'working.docx')));
});
