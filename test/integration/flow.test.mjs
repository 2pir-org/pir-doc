// Интеграционный прогон без браузера: настоящий HTTP-сервер, движок документов (SDK), комнаты и MCP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../../server/index.mjs';

Object.assign(globalThis, { WebSocket });

test('интеграционный прогон: API, комнаты, MCP', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'svod-int-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const app = await createApp({ env: { SVOD_DATA: dataDir, SVOD_PORT: String(port), SVOD_HOST: '127.0.0.1' }, log: () => {} });
  await app.listen();
  let mcp;
  t.after(async () => {
    await mcp?.close().catch(() => {});
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  // состояние, которое передаётся между шагами
  const ctx = {};
  const call = async (path, { method = 'GET', cookie, body, headers = {} } = {}) => {
    const init = { method, headers: { ...headers, ...(cookie ? { cookie } : {}) } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const res = await fetch(`${base}${path}`, init);
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.arrayBuffer(), headers: res.headers };
  };
  const fixture = new URL('../fixtures/contract.docx', import.meta.url);

  await t.test('первый запуск: health, регистрация первого, закрытая регистрация', async () => {
    assert.equal((await call('/api/health')).data.bootstrap, true);
    assert.equal((await call('/api/documents')).status, 401);
    const anna = await call('/api/users', { method: 'POST', body: { name: 'Анна' } });
    assert.equal(anna.status, 200);
    const cookie = anna.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('/api/users', { method: 'POST', body: { name: 'Сам' } })).status, 403);
    ctx.cookie = cookie;
  });

  await t.test('выгрузка DOCX создаёт комнату из файла', async () => {
    const form = new FormData();
    form.append('file', new Blob([readFileSync(fixture)]), 'contract.docx');
    form.append('title', 'Договор поставки № 17');
    const made = await call('/api/documents', { method: 'POST', cookie: ctx.cookie, body: form });
    assert.equal(made.status, 201);
    assert.equal(made.data.seeded, true);
    assert.equal(made.data.myRole, 'owner');
    ctx.doc = made.data.id;
  });

  await t.test('без ключа комната отклоняет и пустого токена, и постороннего', async () => {
    const join = (token) => new Promise((resolve) => {
      const provider = new HocuspocusProvider({ url: `${base.replace('http', 'ws')}/collab`, name: ctx.doc, document: new Y.Doc(), token });
      provider.on('synced', () => { provider.destroy(); resolve('synced'); });
      setTimeout(() => { const state = provider.status; provider.destroy(); resolve(state); }, 2500);
    });
    assert.equal(await join('мусор'), 'disconnected');
    const stranger = app.store.createUser({ name: 'Посторонний' }).user;
    assert.equal((await call(`/api/documents/${ctx.doc}`, { cookie: `svod_session=${app.auth.issueSession(stranger.id)}` })).status, 404);
    const ticket = await call(`/api/documents/${ctx.doc}/collab-token`, { cookie: ctx.cookie });
    assert.equal(ticket.status, 200);
    assert.equal(await join(ticket.data.token), 'synced');
  });

  await t.test('приглашение: вход без учётной записи, роли, агент не допущен сам', async () => {
    const invite = await call(`/api/documents/${ctx.doc}/invites`, { method: 'POST', cookie: ctx.cookie, body: { role: 'suggester' } });
    assert.equal(invite.status, 200);
    const bad = await call('/api/invites/redeem', {method:'POST', body:{token:invite.data.token, name:'  '}});
    assert.equal(bad.status, 400);
    const redeemed = await call('/api/invites/redeem', { method: 'POST', body: { token: invite.data.token, name: 'Борис' } });
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.data.document.myRole, 'suggester');
    const again = await call('/api/session', {method:'POST', body:{token:redeemed.data.loginKey}});
    assert.equal(again.status, 200);
    assert.equal(again.data.user.id, redeemed.data.user.id);
    assert.ok(!Object.hasOwn(again.data, 'loginKey'));
    assert.equal((await call('/api/invites/redeem', { method: 'POST', body: { token: invite.data.token, name: 'Ещё раз' } })).status, 404);
    assert.equal((await call(`/api/documents/${ctx.doc}/versions`, { method: 'POST', cookie: redeemed.headers.get('set-cookie').split(';')[0], body: {} })).status, 403, 'наблюдателю и предложениям — без права сохранять версии');
  });

  await t.test('MCP: без токена не пускает; агент не допущен, пока его не добавили', async () => {
    assert.equal((await fetch(`${base}/mcp`, { method: 'POST' })).status, 401);
    mcp = new Client({ name: 'svod-test', version: '1' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), { requestInit: { headers: { Authorization: `Bearer ${app.config.agentToken}` } } }));
    const listed = await mcp.callTool({ name: 'list_documents', arguments: {} });
    assert.deepEqual(JSON.parse(listed.content[0].text), []);
    const denied = await mcp.callTool({ name: 'read_document', arguments: { document_id: ctx.doc } });
    assert.equal(denied.isError, true);
  });

  await t.test('MCP: рабочий цикл агента по допущенному документу', async () => {
    assert.equal((await call(`/api/documents/${ctx.doc}/agent`, { method: 'POST', cookie: ctx.cookie, body: {} })).data.members.filter((m) => m.agent).length, 1);
    const tool = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
    const id = ctx.doc;
    assert.equal((await tool('suggest_replacement', { document_id: id, find: 'нет такого текста', replace: 'x' })).error !== undefined, true);
    assert.ok((await tool('suggest_replacement', { document_id: id, find: '10 (десяти) рабочих дней', replace: '30 (тридцать) календарных дней', comment: 'Срок по шаблону — 30 календарных дней.' })).commentId);
    assert.equal((await tool('suggest_insertion', { document_id: id, after: 'Арбитражном суде города Москвы', text: ' (после претензии)' })).inserted, ' (после претензии)');
    const question = await tool('add_comment', { document_id: id, find: 'неустойку', text: 'Подтвердите размер.' });
    assert.equal((await tool('reply_to_comment', { document_id: id, comment_id: question.commentId, text: 'Жду ответа.' })).parentId, question.commentId);
    const state = await tool('read_document', { document_id: id });
    assert.match(state.text, /30 \(тридцать\) календарных дней/);
    assert.equal(state.suggestions.length, 4);
    assert.equal(state.comments.filter((c) => c.id === question.commentId)[0].parentId, null);
    assert.equal((await tool('resolve_comment', { document_id: id, comment_id: question.commentId })).status, 'resolved');
    assert.equal((await tool('read_document', { document_id: id })).comments.some((c) => c.id === question.commentId), false, 'закрытая ветка не показывается как открытая');
    assert.equal((await tool('list_suggestions', { document_id: id })).length, 4);
    const version = await tool('save_version', { document_id: id, label: 'Проверка' });
    assert.equal(version.n, 1);
    const file = await call(`/api/documents/${id}/versions/1.docx`, { cookie: ctx.cookie });
    const xml = execFileSync('unzip', ['-p', join(dataDir, 'files', id, 'v-0001.docx'), 'word/document.xml'], { encoding: 'utf8' });
    assert.ok(xml.includes('<w:ins ') && xml.includes('<w:del ') && file.data.byteLength === version.bytes);
  });

  await t.test('исходный файл не изменён, версию не читает посторонний, удаление документа владельцем', async () => {
    assert.ok(readFileSync(app.store.sourcePath(ctx.doc)).equals(readFileSync(fixture)));
    assert.equal((await call(`/api/documents/${ctx.doc}/versions/1.docx`)).status, 401);
    const stranger = app.store.createUser({ name: 'Ещё один' }).user;
    assert.equal((await call(`/api/documents/${ctx.doc}`, { method: 'DELETE', cookie: `svod_session=${app.auth.issueSession(stranger.id)}` })).status, 404);
    assert.equal((await call(`/api/documents/${ctx.doc}`, { method: 'DELETE', cookie: ctx.cookie })).status, 204);
    assert.equal(readFileSync(join(dataDir, 'documents.json'), 'utf8'), '{}');
  });

  await mcp.close();
});
