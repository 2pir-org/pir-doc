// База «Свода» в портале DSH: базовый путь, рамка, вход по подписанному утверждению.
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
  assert.equal(normalizeBasePath('/paralegal-plugins/svod'), '/paralegal-plugins/svod');
  assert.equal(normalizeBasePath('paralegal-plugins/svod/'), '/paralegal-plugins/svod');
  assert.equal(normalizeBasePath('  /a/b  '), '/a/b');
});

test('базовый путь снимается с пути запроса; путь без него принимается как есть', () => {
  assert.equal(stripBasePath('/api/users', ''), '/api/users');
  assert.equal(stripBasePath('/paralegal-plugins/svod', '/paralegal-plugins/svod'), '/');
  assert.equal(stripBasePath('/paralegal-plugins/svod/api/users', '/paralegal-plugins/svod'), '/api/users');
  assert.equal(stripBasePath('/api/users', '/paralegal-plugins/svod'), '/api/users', 'портал DSH префикс уже снял');
  assert.equal(stripBasePath('/paralegal-plugins/svodx', '/paralegal-plugins/svod'), '/paralegal-plugins/svodx');
});

test('каталог данных обязан быть абсолютным', () => {
  assert.equal(resolveDataDir({ SVOD_DATA: '/tmp/svod-data' }), '/tmp/svod-data');
  assert.throws(() => resolveDataDir({ SVOD_DATA: 'data' }), /абсолютным/);
});

test('кому разрешено встраивать «Свод» в рамку — настройка, по умолчанию никому', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'svod-unit-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  assert.equal(loadConfig({ SVOD_DATA: dataDir }).frameAncestors, "'none'");
  assert.equal(loadConfig({ SVOD_DATA: dataDir, SVOD_FRAME_ANCESTORS: "'self'" }).frameAncestors, "'self'");
});

test('слушатель — своя машина; порт может быть выбран системой', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'svod-unit-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ SVOD_DATA: dataDir });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(loadConfig({ SVOD_DATA: dataDir, SVOD_PORT: '0' }).port, 0);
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
  const dataDir = mkdtempSync(join(tmpdir(), 'svod-unit-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = new Store(loadConfig({ SVOD_DATA: dataDir }));
  const first = store.upsertExternalUser({ externalId: 'sso:ivanov', name: 'Иванов И.', email: 'i@example.com' });
  assert.equal(store.userByExternalId('sso:ivanov')?.id, first.id);
  const again = store.upsertExternalUser({ externalId: 'sso:ivanov', name: 'Иванов Иван' });
  assert.equal(again.id, first.id, 'тот же сотрудник');
  assert.equal(again.name, 'Иванов Иван');
  assert.equal(store.upsertExternalUser({ externalId: 'sso:petrov', name: 'Петров П.' }).id !== first.id, true);
});
