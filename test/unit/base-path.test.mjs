// База πR Doc в портале DSH: базовый путь, рамка, вход по подписанному утверждению.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, normalizeBasePath, resolveDataDir, stripBasePath } from '../../server/config.mjs';
import { signAssertion, verifyAssertion } from '../../server/auth.mjs';
import { Store } from '../../server/store.mjs';

test('базовый путь: пустой, с косой чертой и без неё', () => {
  assert.equal(normalizeBasePath(''), '');
  assert.equal(normalizeBasePath('/'), '');
  assert.equal(normalizeBasePath('/paralegal-plugins/pir-doc'), '/paralegal-plugins/pir-doc');
  assert.equal(normalizeBasePath('paralegal-plugins/pir-doc/'), '/paralegal-plugins/pir-doc');
  assert.equal(normalizeBasePath('  /a/b  '), '/a/b');
});

test('базовый путь снимается с пути запроса; путь без него принимается как есть', () => {
  assert.equal(stripBasePath('/api/users', ''), '/api/users');
  assert.equal(stripBasePath('/paralegal-plugins/pir-doc', '/paralegal-plugins/pir-doc'), '/');
  assert.equal(stripBasePath('/paralegal-plugins/pir-doc/api/users', '/paralegal-plugins/pir-doc'), '/api/users');
  assert.equal(stripBasePath('/api/users', '/paralegal-plugins/pir-doc'), '/api/users', 'портал DSH префикс уже снял');
  assert.equal(stripBasePath('/paralegal-plugins/pir-docx', '/paralegal-plugins/pir-doc'), '/paralegal-plugins/pir-docx');
});

test('каталог данных обязан быть абсолютным', () => {
  assert.equal(resolveDataDir({ PIR_DOC_DATA: '/tmp/pir-doc-data' }), '/tmp/pir-doc-data');
  assert.throws(() => resolveDataDir({ PIR_DOC_DATA: 'data' }), /абсолютным/);
});

test('кому разрешено встраивать πR Doc в рамку — настройка, по умолчанию никому', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pir-doc-unit-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  assert.equal(loadConfig({ PIR_DOC_DATA: dataDir }).frameAncestors, "'none'");
  assert.equal(loadConfig({ PIR_DOC_DATA: dataDir, PIR_DOC_FRAME_ANCESTORS: "'self'" }).frameAncestors, "'self'");
});

test('слушатель — своя машина; порт может быть выбран системой', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pir-doc-unit-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ PIR_DOC_DATA: dataDir });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(loadConfig({ PIR_DOC_DATA: dataDir, PIR_DOC_PORT: '0' }).port, 0);
});

test('утверждение: подпись верна, подделка и просрочка — нет', () => {
  const secret = 'секрет-32-байта-под-пись';
  const now = Date.now();
  const assertion = signAssertion(secret, { sub: 'sso:ivanov', name: 'Иванов И.', email: 'i@example.com', exp: now + 60_000 });
  const claims = verifyAssertion(secret, assertion, { now });
  assert.equal(claims.sub, 'sso:ivanov');
  assert.equal(claims.name, 'Иванов И.');
  assert.equal(claims.email, 'i@example.com');
  assert.equal(verifyAssertion(secret, assertion + 'x', { now }), null, 'изменённая подпись');
  assert.equal(verifyAssertion('чужой-секрет', assertion, { now }), null, 'чужой секрет');
  assert.equal(verifyAssertion(secret, assertion, { now: now + 120_000 }), null, 'просрочено');
  assert.equal(verifyAssertion(secret, 'мусор', { now }), null);
  assert.equal(verifyAssertion(secret, signAssertion(secret, { name: 'Без ключа', exp: now + 60_000 }), { now }), null, 'без ключа идентичности');
});

test('сотрудник внешней системы: заводится по ключу, обновляется по имени', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pir-doc-unit-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = new Store(loadConfig({ PIR_DOC_DATA: dataDir }));
  const first = store.upsertExternalUser({ externalId: 'sso:ivanov', name: 'Иванов И.', email: 'i@example.com' });
  assert.equal(store.userByExternalId('sso:ivanov')?.id, first.id);
  const again = store.upsertExternalUser({ externalId: 'sso:ivanov', name: 'Иванов Иван' });
  assert.equal(again.id, first.id, 'тот же сотрудник');
  assert.equal(again.name, 'Иванов Иван');
  assert.equal(store.upsertExternalUser({ externalId: 'sso:petrov', name: 'Петров П.' }).id !== first.id, true);
});

test('старое окружение и сессия сохраняются, при конфликте приоритет у новых имён', async t => {
  const {readSessionCookie, clearSessionCookies, sessionCookie} = await import('../../server/auth.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'pir-doc-compat-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const config = loadConfig({SVOD_DATA: dir, SVOD_PORT: '8282', PIR_DOC_PORT: '0', SVOD_SECRET: 'existing'});
  assert.equal(config.dataDir, dir);
  assert.equal(config.port, 0);
  assert.equal(config.secret, 'existing');
  assert.match(sessionCookie('fresh', true), /^pir_doc_session=fresh; .*HttpOnly.*Secure/);
  assert.equal(readSessionCookie('svod_session=kept'), 'kept');
  assert.equal(readSessionCookie('svod_session=kept; pir_doc_session=fresh'), 'fresh');
  assert.equal(readSessionCookie('pir_doc_session=; svod_session=kept'), '');
  const cleared = clearSessionCookies(true);
  assert.deepEqual(cleared.map(s => s.split('=')[0]), ['pir_doc_session', 'svod_session']);
  assert.ok(cleared.every(s => s.includes('Max-Age=0') && s.includes('Secure')));
});

test('ключ портала отделён от ключей сессии и агента', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pir-doc-unit-'));
  t.after(() => rmSync(dataDir, {recursive:true, force:true}));
  const env = {PIR_DOC_DATA:dataDir};
  const {secret, agentToken} = loadConfig(env);
  for (const key of [secret, agentToken, ' ']) {
    assert.throws(() => loadConfig({...env,PIR_DOC_SSO_SECRET:key}), /отдельный секрет/);
  }
});
