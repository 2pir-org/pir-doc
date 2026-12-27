import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/config.mjs';
import { Store, AGENT_ID } from '../../server/store.mjs';
import { Auth, parseCookies, sessionCookie } from '../../server/auth.mjs';

const setup = (t, env = {}) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pir-doc-unit-'));
  const config = loadConfig({ PIR_DOC_DATA: dataDir, ...env });
  const store = new Store(config);
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return { config, store, auth: new Auth(config, store) };
};

test('сессия: подписанная cookie читается назад, подделанная и просроченная — нет', (t) => {
  const { store, auth } = setup(t);
  const { user } = store.createUser({ name: 'Анна' });
  assert.equal(auth.parseSession(auth.issueSession(user.id))?.id, user.id);
  const [id, exp, sig] = auth.issueSession(user.id).split('.');
  assert.equal(auth.parseSession(`${id}.${exp}.${sig.slice(0, -2)}xx`), null, 'изменённая подпись');
  assert.equal(auth.parseSession(`${id}.${Date.now() - 1000}.${sig}`), null, 'просроченная');
  assert.equal(auth.parseSession('мусор'), null);
  assert.equal(auth.parseSession(`${'нет-такого'}.${exp}.${sig}`), null, 'неизвестный пользователь');
});

test('cookie сессии: HttpOnly, SameSite=Lax, Secure только по https; разбор заголовка', () => {
  assert.equal(sessionCookie('abc', false), 'pir_doc_session=abc; Path=/; HttpOnly; SameSite=Lax');
  assert.match(sessionCookie('abc', true), /; Secure$/);
  assert.match(sessionCookie(null, false), /Max-Age=0/);
  assert.deepEqual(parseCookies('a=1; pir_doc_session=x.y.z; b=2'), { a: '1', pir_doc_session: 'x.y.z', b: '2' });
});

test('ключ входа хранится только хешем', (t) => {
  const { store } = setup(t);
  const { user, token } = store.createUser({ name: 'Борис' });
  assert.equal(store.userByToken(token)?.id, user.id);
  assert.equal(store.userByToken(token + 'x'), null);
  assert.equal(JSON.stringify(store.users.data).includes(token), false);
});

test('токен комнаты: только свой документ, свой участник и срок', (t) => {
  const { store, auth } = setup(t);
  const anna = store.createUser({ name: 'Анна' }).user;
  const doc = store.createDocument({ title: 'Д', ownerId: anna.id, tempDocx: new URL('../fixtures/contract.docx', import.meta.url).pathname });
  const other = store.createDocument({ title: 'Д2', ownerId: anna.id, tempDocx: new URL('../fixtures/contract.docx', import.meta.url).pathname });
  const token = auth.issueCollabToken(doc.id, anna.id);
  assert.deepEqual(auth.verifyCollabToken(token, doc.id), { documentId: doc.id, userId: anna.id });
  assert.equal(auth.verifyCollabToken(token, other.id), null, 'билет другого документа');
  assert.equal(auth.verifyCollabToken(auth.issueCollabToken(doc.id, anna.id, -1000), doc.id), null, 'просрочен');
  assert.equal(auth.verifyCollabToken(token + 'x', doc.id), null, 'подделанная подпись');
  assert.equal(auth.verifyCollabToken('', doc.id), null);
});

test('билет агента действует на любую комнату; право проверяет состав участников', (t) => {
  const { store, auth } = setup(t);
  const doc = store.createDocument({ title: 'Д', ownerId: 'u1', tempDocx: new URL('../fixtures/contract.docx', import.meta.url).pathname });
  const ticket = auth.issueAgentTicket();
  assert.deepEqual(auth.verifyCollabToken(ticket, doc.id), { documentId: doc.id, userId: AGENT_ID });
  assert.equal(auth.verifyCollabToken(ticket.slice(0, -2) + 'xx', doc.id), null);
  assert.equal(store.roleIn(doc, AGENT_ID), null, 'агент не допущен, пока его не добавили');
  store.setMember(doc, AGENT_ID, 'suggester');
  assert.equal(store.roleIn(doc, AGENT_ID), 'suggester');
});

test('агент входит токеном агента из конфигурации и не совпадает с людьми', (t) => {
  const { config, store } = setup(t);
  store.ensureAgent('Агент');
  assert.equal(store.userByToken(config.agentToken)?.id, AGENT_ID);
  assert.equal(store.publicUser(store.userByToken(config.agentToken)).agent, true);
});

test('роли: владелец больше редактора, редактор больше предложений, наблюдатель только читает', (t) => {
  const { store } = setup(t);
  assert.equal(store.hasRole('owner', 'editor'), true);
  assert.equal(store.hasRole('editor', 'suggester'), true);
  assert.equal(store.hasRole('suggester', 'editor'), false);
  assert.equal(store.hasRole('viewer', 'suggester'), false);
});

test('приглашение: одноразовое, без роли владельца, с истёкшим сроком', async (t) => {
  const { config, store } = setup(t, { PIR_DOC_INVITE_TTL_HOURS: '0' });
  const anna = store.createUser({ name: 'Анна' }).user;
  const doc = store.createDocument({ title: 'Д', ownerId: anna.id, tempDocx: new URL('../fixtures/contract.docx', import.meta.url).pathname });
  assert.throws(() => store.createInvite({ documentId: doc.id, role: 'owner', createdBy: anna.id }));
  assert.throws(() => store.createInvite({ documentId: doc.id, role: 'шпион', createdBy: anna.id }));
  const expired = store.createInvite({ documentId: doc.id, role: 'suggester', createdBy: anna.id });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(store.takeInvite(expired), null, 'просроченное приглашение гасится');
  config.inviteTtlMs = 3600_000;
  const fresh = store.createInvite({ documentId: doc.id, role: 'viewer', createdBy: anna.id });
  assert.equal(store.takeInvite(fresh)?.role, 'viewer');
  assert.equal(store.takeInvite(fresh), null, 'второй раз то же приглашение не действует');
});

test('документ: участники, удаление, версии по порядку', (t) => {
  const { config, store } = setup(t);
  const anna = store.createUser({ name: 'Анна' }).user;
  const boris = store.createUser({ name: 'Борис' }).user;
  const doc = store.createDocument({ title: 'Д', ownerId: anna.id, tempDocx: new URL('../fixtures/contract.docx', import.meta.url).pathname });
  assert.deepEqual(Object.keys(doc.members), [anna.id]);
  assert.equal(store.listDocuments(boris.id).length, 0, 'чужие документы не видны в списке');
  store.setMember(doc, boris.id, 'editor');
  assert.equal(store.listDocuments(boris.id).length, 1);
  assert.throws(() => store.removeMember(doc, anna.id), /владельца/);
  assert.throws(() => store.setMember(doc, boris.id, 'admin'), /неизвестная роль/);
  const snapshot = join(config.dataDir, 'snapshot.docx');
  copyFileSync(store.sourcePath(doc.id), snapshot);
  const first = store.addVersion(doc, { label: 'первая', by: anna.id, path: snapshot });
  assert.equal(first.n, 1);
  assert.equal(doc.versions.at(-1).label, 'первая');
  store.deleteDocument(doc);
  assert.equal(store.getDocument(doc.id), null);
});

test('каталог данных создаётся, секреты — файлы с правами 0600 и не в журнале', (t) => {
  const { config } = setup(t);
  assert.ok(config.secret.length >= 32);
  assert.ok(config.agentToken.startsWith('pir_doc_agent_'));
  for (const name of ['.secret', '.agent-token']) {
    assert.equal((statSync(join(config.dataDir, name)).mode & 0o777).toString(8), '600', name);
  }
});

test('ранее выданное приглашение восстанавливается по отпечатку только до погашения', async t => {
  const {createHash, createHmac} = await import('node:crypto');
  const {config, store} = setup(t);
  const owner = store.createUser({name: 'Автор'}).user;
  const doc = store.createDocument({title: 'Д', ownerId: owner.id, tempDocx: new URL('../fixtures/contract.docx', import.meta.url).pathname});
  const id = 'old-invite';
  const token = 'invite_' + id + '.' + createHmac('sha256', config.secret).update('svod-invite:' + id).digest('base64url');
  const key = createHash('sha256').update(token).digest('hex');
  store.invites.data[key] = {id, documentId: doc.id, role: 'viewer', createdBy: owner.id, expiresAt: Date.now() + 60000};
  assert.equal(store.listInvites(doc, owner.id)[0].token, token);
  assert.equal(store.takeInvite(token).role, 'viewer');
  assert.equal(store.takeInvite(token), null);
});

test('Остановленный личный профиль переносится с историей и комнатой без переноса ключей', async t => {
  const {execFileSync} = await import('node:child_process');
  const {writeFileSync, readFileSync} = await import('node:fs');
  const {store, config} = setup(t);
  const target = setup(t).config;
  const {user,token} = store.createUser({name:'Автор', externalId:'staff'});
  store.ensureAgent('Агент');
  const doc = store.createDocument({title:'Документ',ownerId:user.id,tempDocx:'test/fixtures/contract.docx'});
  doc.seeded = true;
  store.setMember(doc, AGENT_ID,'suggester');
  const version = join(config.dataDir, 'snapshot.docx');
  copyFileSync(store.sourcePath(doc.id),version);
  store.addVersion(doc,{by:user.id,path:version});
  writeFileSync(store.roomPath(doc.id),'проверка комнаты');
  const transfer = id => execFileSync(process.execPath,['server/cli.mjs','profile','import',config.dataDir,id],
    {env:{PIR_DOC_DATA:target.dataDir},stdio:'pipe'});
  assert.throws(() => transfer('other'));
  transfer('staff');
  transfer('staff');
  const current = new Store(target);
  const newOwner = current.userByExternalId('staff');
  assert.equal(current.userByToken(token),null);
  assert.equal(current.listDocuments(newOwner.id).length,1);
  assert.equal(current.roleIn(current.getDocument(doc.id),current.agentFor(newOwner.id)),'suggester');
  assert.equal(readFileSync(current.roomPath(doc.id),'utf8'),'проверка комнаты');
  assert.deepEqual(readFileSync(current.versionPath(doc.id,1)),readFileSync(store.versionPath(doc.id,1)));
  writeFileSync(store.versionPath(doc.id,1),'изменённый файл');
  assert.throws(() => transfer('staff'));
  assert.deepEqual(readFileSync(current.versionPath(doc.id,1)),readFileSync(store.sourcePath(doc.id)));
});

test('Удаление пользователя сохраняет независимое право владельца у агента', t => {
  const {store} = setup(t);
  const {user} = store.createUser({name:'Автор'});
  const agent = store.profileAgent(user);
  const doc = store.createDocument({title:'Документ',ownerId:agent.id,tempDocx:'test/fixtures/contract.docx'});
  store.setMember(doc,user.id,'editor');
  store.removeMember(doc,user.id);
  assert.deepEqual(doc.members,{[agent.id]:'owner'});
});
