// πR Doc под базовым путём портала DSH: маршруты, рамка, вход по утверждению, адрес комнаты.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/index.mjs';
import { signAssertion } from '../../server/auth.mjs';

const BASE = '/paralegal-plugins/pir-doc';

test('πR Doc под базовым путём: маршруты, рамка, вход по утверждению, адрес комнаты', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pir-doc-base-'));
  const port = 30000 + Math.floor(Math.random() * 20000);
  const origin = `http://127.0.0.1:${port}`;
  const app = await createApp({
    env: {
      PIR_DOC_DATA: dataDir,
      PIR_DOC_PORT: String(port),
      PIR_DOC_HOST: '127.0.0.1',
      PIR_DOC_BASE_PATH: BASE,
      PIR_DOC_SSO_SECRET: 'test-portal-secret',
      PIR_DOC_ISSUE_LOGIN_KEYS: '0',
      PIR_DOC_FRAME_ANCESTORS: "'self'",
    },
    log: () => {},
  });
  await app.listen();
  t.after(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const call = async (path, { method = 'GET', cookie, body, headers = {} } = {}) => {
    const init = { method, headers: { ...headers, ...(cookie ? { cookie } : {}) } };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(origin + path, init);
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text(), headers: res.headers };
  };

  await t.test('маршруты отвечают и с префиксом, и без него', async () => {
    assert.equal((await call('/api/health')).status, 200, 'путь без префикса — его уже снял портал DSH');
    const health = await call(BASE + '/api/health');
    assert.equal(health.data.protocol, 1);
    const license = await call(BASE + '/license.txt');
    assert.match(license.data, /GNU AFFERO GENERAL PUBLIC LICENSE/);
    assert.match(license.data, /Harbour/);
    assert.equal(health.status, 200, 'путь с префиксом');
    assert.deepEqual(health.data.portal, {basePath:BASE, sso:true, sameOrigin:true});
    assert.ok(!JSON.stringify(health.data).includes(app.config.assertionSecret));
  });

  await t.test('страница отдаётся с рамкой, разрешённой порталом', async () => {
    const page = await call('/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
  });

  await t.test('портал не может подменять утверждения ключом сессий', async () => {
    const bad = signAssertion(app.config.secret, {sub: 'test', exp: Date.now() + 60000});
    assert.equal((await call('/api/session/assert', {method:'POST', body:{assertion:bad}})).status, 401);
  });

  await t.test('вход по подписанному утверждению заводит сотрудника', async () => {
    const secret = app.config.assertionSecret;
    const assertion = signAssertion(secret, {
      sub: 'sso:ivanov',
      name: 'Иванов И.',
      email: 'i@example.com',
      exp: Date.now() + 60_000,
    });
    const bad = await call('/api/session/assert', { method: 'POST', body: { assertion: assertion + 'x' } });
    assert.equal(bad.status, 401, 'испорченное утверждение');
    const entered = await call('/api/session/assert', { method: 'POST', body: { assertion } });
    assert.equal(entered.status, 200);
    assert.equal(entered.data.user.name, 'Иванов И.');
    assert.ok(entered.data.token, 'сессия выдана');
    const cookie = entered.headers.get('set-cookie').split(';')[0];
    const me = await call('/api/users/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.data.name, 'Иванов И.');
  });

  await t.test('адрес комнаты и ссылки ведут на базовый путь', async () => {
    const cookie = (await call('/api/session/assert', {
      method: 'POST',
      body: {
        assertion: signAssertion(app.config.assertionSecret, { sub: 'sso:ivanov', name: 'Иванов И.', exp: Date.now() + 60_000 }),
      },
    })).headers.get('set-cookie').split(';')[0];
    const form = new FormData();
    form.append('file', new Blob([readFileSync(new URL('../fixtures/contract.docx', import.meta.url))]), 'contract.docx');
    form.append('title', 'Договор поставки № 17');
    const made = await fetch(origin + '/api/documents', { method: 'POST', headers: { cookie }, body: form });
    assert.equal(made.status, 201);
    const document = await made.json();
    const ticket = await (await fetch(origin + `/api/documents/${document.id}/collab-token`, { headers: { cookie } })).json();
    assert.equal(ticket.wsUrl, `ws://127.0.0.1:${port}${BASE}/collab`);
    const invite = await (await fetch(origin + `/api/documents/${document.id}/invites`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'suggester' }),
    })).json();
    const guest = await call('/api/invites/redeem', {method:'POST', body:{token: invite.token, name: 'Гость'}});
    assert.equal(guest.status, 200);
    assert.ok(!Object.hasOwn(guest.data, 'loginKey'));
    assert.ok(guest.headers.get('set-cookie')?.includes('HttpOnly'));
    assert.match(invite.url, new RegExp('^http://127\\.0\\.0\\.1:' + port + BASE + '/\\?invite='));
  });
});
