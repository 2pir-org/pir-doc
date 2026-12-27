// HTTP-интерфейс программы: страницы, API документов, приглашения, версии. Комнаты и MCP — на том же порту.
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createReadStream, existsSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, normalize } from 'node:path';
import { AGENT_ID, ROLES, sha256, summarize } from './store.mjs';
import { readSessionCookie, readBody, readJson, clearSessionCookies, sessionCookie, verifyAssertion } from './auth.mjs';
import { stripBasePath } from './config.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };
// страницы не могут обратиться наружу: вторая линия защиты периметра после выключенной телеметрии
// страницы не могут обратиться наружу: вторая линия защиты периметра после выключенной телеметрии.
// Кому программу разрешено встраивать в рамку — настройка: по умолчанию никому.
const cspOf = (frameAncestors) => "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors " + frameAncestors + "; base-uri 'self'; form-action 'self'";
const { version } = createRequire(import.meta.url)('../package.json');
const reviewRunId = value => typeof value === 'string' && /^run-[a-zA-Z0-9-]{1,60}$/u.test(value);
const reviewHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const boundedText = (value, limit) => typeof value === 'string' && value.length <= limit;
const reviewMatches = (doc, key, sha, runId) => doc.seeded && doc.reviewKey === key &&
  (doc.source?.sha256 === sha || doc.reviewSnapshots?.some(item => item.runId === runId && item.sha256 === sha));

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(payload);
}

export function createHttpHandler(ctx) {
  const { config, store, auth, agent } = ctx;
  const pendingImports = new Map();
  const names = () => new Map(Object.values(store.users.data).map((u) => [u.id, u.name]));
  const secure = (req) => (req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https' || Boolean(req.socket.encrypted);
  // публичный адрес программы: снаружи она живёт под базовым путём (портал)
  const base = (req) => (config.publicUrl || `${secure(req) ? 'https' : 'http'}://${req.headers.host}`).replace(/\/+$/, '') + config.basePath;
  const currentUser = (req) => {
    const bearer = /^Bearer\s+(.+)$/.exec(req.headers.authorization ?? '');
    return bearer ? auth.userByToken(bearer[1]) : auth.parseSession(readSessionCookie(req.headers.cookie));
  };
  const needUser = (req) => currentUser(req) ?? (() => { throw new HttpError(401, 'нужен вход'); })();
  const needDocument = (req, id, minRole) => {
    const userId = needUser(req).id;
    const document = store.getDocument(id);
    const role = document ? store.roleIn(document, userId) : null;
    // чужой документ неотличим от отсутствующего
    if (!role) throw new HttpError(404, 'документ не найден', 'DOCUMENT_UNAVAILABLE');
    if (minRole && !store.hasRole(role, minRole)) throw new HttpError(403, 'недостаточно прав');
    return { document, role, userId };
  };
  const view = (document, userId) => ({ ...summarize(document, names(), userId), myAgentId:store.agentFor(userId), seeded: document.seeded, source: document.source,
    versions: document.versions, currentVersion: document.currentVersion ?? null,
    ...(document.reviewKey ? {reviewKey: document.reviewKey,
      reviewRunId: document.reviewRunId ?? null,
      reviewSnapshots: document.reviewSnapshots ?? []} : {}) });
  const download = (res, file, name, bytes) => {
    if (!existsSync(file)) throw new HttpError(404, 'файл не найден');
    res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'content-length': bytes?.length ?? statSync(file).size, 'cache-control': 'no-store' });
    if (bytes) res.end(bytes);
    else createReadStream(file).pipe(res);
  };

  const setSession = (res, req, user) => send(res, 200, { user: store.publicUser(user) }, { 'set-cookie': sessionCookie(auth.issueSession(user.id), secure(req)) });

  async function importDocument(userId, title, bytes, reviewKey) {
    const temp = join(config.dataDir, `${randomUUID()}.upload.docx`);
    writeFileSync(temp, bytes);
    let document;
    try {
      document = store.createDocument({ title, ownerId: userId, tempDocx: temp, reviewKey });
    } finally {
      unlinkSync(temp);
    }
    try {
      await agent.seed(document);
    } catch (error) {
      store.deleteDocument(document);
      throw new HttpError(500, `не удалось подготовить документ: ${error.message}`);
    }
    return document;
  }

  // записи из браузера — только с явным JSON (межсайтовая форма такой запрос не отправит)
  const jsonMutation = (req) => {
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'нужен application/json');
  };

  const routes = [
    // bootstrap: пользователей ещё нет — первый зашедший создаёт свою учётную запись сам
    ['GET', /^\/api\/health$/, () => ({ ok: true, name: 'pir-doc', version, protocol: 1,
      portal: {basePath: config.basePath, sso: config.assertionSecret !== config.secret, sameOrigin: config.frameAncestors === "'self'"},
      bootstrap: !Object.keys(store.users.data).some((id) => id !== AGENT_ID) })],
    ['GET', /^\/api\/users\/me$/, (req) => store.publicUser(needUser(req)) ?? {}],
    ['POST', /^\/api\/users$/, async (req, res) => {
      jsonMutation(req);
      const { name, email = '' } = await readJson(req);
      if (!name?.trim()) throw new HttpError(400, 'нужно имя');
      // первый пользователь создаёт себя сам, остальные — по приглашению или командой администратора
      if (Object.keys(store.users.data).some((id) => id !== AGENT_ID)) throw new HttpError(403, 'регистрация закрыта: войдите по приглашению');
      const { user, token: loginKey } = store.createUser({ name: name.trim().slice(0, 100), email: String(email).slice(0, 200) });
      res.setHeader('set-cookie', sessionCookie(auth.issueSession(user.id), secure(req)));
      return { user: store.publicUser(user), ...(config.issueLoginKeys && {loginKey}) };
    }],
    // Только оператор доверенного портала может создать или погасить профиль.
    ['POST', /^\/api\/portal\/profiles$/, async (req) => {
      jsonMutation(req);
      if (config.assertionSecret === config.secret || needUser(req).id !== AGENT_ID)
        throw new HttpError(403, 'требуется доверенный портал');
      const claims = verifyAssertion(config.assertionSecret, (await readJson(req)).assertion);
      if (!claims) throw new HttpError(401, 'утверждение не принято');
      return auth.issueProfile(claims);
    }],
    ['DELETE', /^\/api\/portal\/profiles\/([a-f0-9-]+)$/, (req, res, params) => {
      if (needUser(req).id !== AGENT_ID) throw new HttpError(403, 'требуется доверенный портал');
      auth.revokeProfile(params[0]);
      send(res, 204, '');
    }],
    // вход по подписанному утверждению доверенной системы (портал): пользователь заводится по ключу идентичности
    ['POST', /^\/api\/session\/assert$/, async (req, res) => {
      jsonMutation(req);
      const { assertion, profile } = await readJson(req);
      const claims = auth.portalIdentity(assertion, profile);
      if (!claims) throw new HttpError(401, 'утверждение не принято');
      const user = store.upsertExternalUser({ externalId: claims.sub, name: claims.name || claims.sub, email: claims.email });
      const token = auth.issueSession(user.id, profile);
      res.setHeader('set-cookie', sessionCookie(token, secure(req)));
      return { user: store.publicUser(user), token };
    }],
    ['POST', /^\/api\/session$/, async (req, res) => {
      jsonMutation(req);
      const found = store.userByToken((await readJson(req)).token);
      if (!found) throw new HttpError(401, 'неверный ключ');
      setSession(res, req, found);
    }],
    ['DELETE', /^\/api\/session$/, (req, res) => send(res, 204, '', { 'set-cookie': clearSessionCookies(secure(req)) })],

    ['GET', /^\/api\/documents$/, (req) => { const userId = needUser(req).id; return store.listDocuments(userId).map((d) => view(d, userId)); }],
    ['POST', /^\/api\/documents$/, async (req, res) => {
      const userId = needUser(req).id;
      if (!(req.headers['content-type'] ?? '').startsWith('multipart/form-data')) throw new HttpError(415, 'нужен multipart/form-data');
      const body = await readBody(req, 40 * 1024 * 1024);
      const form = await new Request('http://x/upload', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body }).formData();
      const file = form.get('file');
      if (!file || typeof file === 'string' || !/\.docx$/i.test(file.name ?? '')) throw new HttpError(400, 'нужен файл .docx');
      const title = String(form.get('title') || file.name.replace(/\.docx$/i, '')).trim().slice(0, 200);
      const bytes = Buffer.from(await file.arrayBuffer());
      const reviewKey = form.get('review_key');
      if (reviewKey === null) {
        return send(res, 201, view(await importDocument(userId, title, bytes), userId));
      }
      if (typeof reviewKey !== 'string' || !/^[a-f0-9]{64}$/u.test(reviewKey)) throw new HttpError(400, 'Не удалось определить договор в деле.');
      const reviewRunIdValue = form.get('review_run');
      if (reviewRunIdValue !== null && !reviewRunId(reviewRunIdValue)) throw new HttpError(400, 'Не удалось определить проверку договора.');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const key = JSON.stringify([userId, reviewKey, sha256]);
      const pending = pendingImports.get(key);
      if (pending) return send(res, 200, view(await pending, userId));
      const sameSource = store.listDocuments(userId).find(document =>
        document.seeded && document.reviewKey === reviewKey && document.source?.sha256 === sha256);
      if (sameSource) return send(res, 200, view(sameSource, userId));
      const importing = importDocument(userId, title, bytes, reviewKey);
      pendingImports.set(key, importing);
      try {
        const document = await importing;
        if (reviewRunIdValue) {
          document.reviewRunId = reviewRunIdValue;
          store.touch(document);
        }
        return send(res, 201, view(document, userId));
      } finally {
        pendingImports.delete(key);
      }
    }],
    ['GET', /^\/api\/documents\/([^/]+)$/, (req, res, params) => { const { document, userId } = needDocument(req, params[0]); return view(document, userId); }],
    ['GET', /^\/api\/documents\/([^/]+)\/changes$/, (req, res, [id], url) => {
      const {document} = needDocument(req, id);
      const since = url.searchParams.get('since');
      if (since !== null && !/^[0-9a-f-]{36}\.(0|[1-9]\d{0,15})$/u.test(since)) {
        throw new HttpError(400, 'Неверный указатель изменений.');
      }
      res.setHeader('cache-control', 'no-store');
      return ctx.rooms.changes(document, since);
    }],
    ['GET', /^\/api\/contract-review$/, (req, _res, _params, url) => {
      const userId = needUser(req).id;
      const key = url.searchParams.get('key');
      const sha = url.searchParams.get('sha256');
      const runId = url.searchParams.get('run');
      if (!reviewHash(key) || !reviewHash(sha) || !reviewRunId(runId)) throw new HttpError(400, 'Не удалось определить заключение.');
      const document = store.listDocuments(userId).find(doc => reviewMatches(doc, key, sha, runId));
      return {documentId: document?.id ?? null,
        findings: Object.fromEntries((document?.reviewLinks ?? []).filter(link => link.runId === runId)
          .map(({findingId, status}) => [findingId, status]))};
    }],
    ['GET', /^\/api\/documents\/([^/]+)\/review-links$/, (req, _res, params) => {
      return needDocument(req, params[0]).document.reviewLinks ?? [];
    }],
    ['POST', /^\/api\/documents\/([^/]+)\/review-links$/, async (req, _res, params) => {
      jsonMutation(req);
      const input = await readJson(req, 256 * 1024);
      const {document, role, userId} = needDocument(req, params[0], 'suggester');
      const {runId, findingId, status} = input;
      if (!document.reviewKey || !reviewRunId(runId) || !boundedText(findingId, 240) || !findingId) {
        throw new HttpError(400, 'Не удалось определить замечание.');
      }
      if (status === 'pending' && input.journaled && boundedText(input.claim, 64) &&
          !document.reviewLinks?.some(link => link.claim === input.claim)) {
        const received = await ctx.rooms.waitForEntry(document.id, 'review-recovery', input.claim);
        needDocument(req, params[0], 'suggester');
        if (!received) throw new HttpError(409, 'Дождитесь синхронизации правки.');
      }
      const links = document.reviewLinks ?? [];
      const found = links.find(link => link.runId === runId && link.findingId === findingId);
      const claims = document.reviewClaims ?? [];
      const claimed = claims.find(c => c.runId === runId && c.findingId === findingId);
      const ownClaim = claimed?.id === input.claim && claimed?.userId === userId;
      if (status === 'reserve') {
        if (!reviewMatches(document, document.reviewKey, input.sourceSha, runId)) throw new HttpError(400, 'Замечание относится к другой версии договора.');
        const now = Date.now();
        if (found || claimed?.expires > now) throw new HttpError(409, 'Это замечание уже связано с правкой или его обрабатывает коллега.');
        const claim = randomUUID();
        document.reviewClaims = [...claims.filter(c => c.expires > now),
          {id: claim, userId, expires: now + 120_000, runId, findingId, sourceSha: input.sourceSha}];
        store.touch(document);
        return {claim};
      }
      if (status === 'release') {
        if (ownClaim) {
          document.reviewClaims = claims.filter(c => c !== claimed);
          store.touch(document);
        }
        return {};
      }
      if (status === 'pending') {
        if (found?.claim === input.claim && found.createdBy === userId) return found;
        if (!ownClaim || found) throw new HttpError(409, 'Связь с правкой уже занята. Сверьте пункт договора.');
        const link = store.recordReview(document, claimed, input);
        if (!link) throw new HttpError(400, 'Не удалось связать правку с замечанием.');
        return link;
      }
      if (!store.hasRole(role, 'editor')) throw new HttpError(403, 'Решение может сохранить только редактор.');
      if (!['accepted', 'rejected', 'mixed', 'undo'].includes(status)) throw new HttpError(400, 'Неизвестный статус правки.');
      if (!found) throw new HttpError(404, 'Правка не связана с замечанием.');
      const {revision = 0} = found;
      const next = status === 'undo' ? 'pending' : status;
      if (found.status === next && (input.revision === revision || input.revision === revision - 1)) return found;
      if (input.revision !== revision || (status !== 'undo' && found.status !== 'pending')) {
        throw new HttpError(409, 'Решение по правке уже изменилось. Обновите заключение.');
      }
      found.status = next;
      found.revision = revision + 1;
      store.touch(document);
      return found;
    }],
    ['POST', /^\/api\/documents\/([^/]+)\/review-snapshots$/, async (req, _res, params) => {
      jsonMutation(req);
      const {runId, sha256} = await readJson(req);
      const {document} = needDocument(req, params[0], 'editor');
      if (!document.reviewKey || !reviewRunId(runId) || !reviewHash(sha256)) throw new HttpError(400, 'Не удалось связать заключение с договором.');
      const snapshots = document.reviewSnapshots ?? [];
      if (!snapshots.some(item => item.runId === runId && item.sha256 === sha256)) {
        document.reviewSnapshots = [...snapshots, {runId, sha256}];
        store.touch(document);
      }
      return {runId, sha256};
    }],
    ['PATCH', /^\/api\/documents\/([^/]+)$/, async (req, res, params) => {
      jsonMutation(req);
      const { document, userId } = needDocument(req, params[0], 'editor');
      const { title } = await readJson(req);
      if (title?.trim()) document.title = title.trim().slice(0, 200);
      store.touch(document);
      return view(document, userId);
    }],
    // DELETE-запросы межсайтовая форма отправить не может (только GET и POST), JSON в них не требуется
    ['DELETE', /^\/api\/documents\/([^/]+)$/, (req, res, params) => {
      store.deleteDocument(needDocument(req, params[0], 'owner').document);
      send(res, 204, '');
    }],
    ['GET', /^\/api\/documents\/([^/]+)\/source\.docx$/, (req, res, params) => {
      const {document} = needDocument(req, params[0], 'suggester');
      download(res, store.sourcePath(document.id), `${document.title}-исходный.docx`);
    }],
    ['GET', /^\/api\/documents\/([^/]+)\/collab-token$/, async (req, res, params) => {
      const { document, userId } = needDocument(req, params[0]);
      if (!document.seeded) await agent.seed(document);
      return { userId, role: store.roleIn(document, userId), token: auth.issueCollabToken(document.id, userId, 60000, needUser(req).profile), wsUrl: `${base(req).replace(/^http/, 'ws')}${config.collabPath}` };
    }],
    ['GET', /^\/api\/documents\/([^/]+)\/versions$/, (req, res, params) => needDocument(req, params[0]).document.versions],
    ['POST', /^\/api\/documents\/([^/]+)\/versions$/, async (req, res, params) => {
      jsonMutation(req);
      const { document, userId } = needDocument(req, params[0], 'editor');
      const {label, barrier} = await readJson(req);
      if (barrier !== undefined) {
        if (!boundedText(barrier, 64) || !await ctx.rooms.waitForEntry(document.id, 'save-barriers', barrier)) {
          throw new HttpError(409, 'Не все правки доставлены. Дождитесь синхронизации и повторите сохранение.');
        }
        needDocument(req, params[0], 'editor');
      }
      const current = ctx.rooms.versionCheckpoint(document);
      const snapshot = await agent.snapshot(document.id, config.dataDir, needUser(req));
      try {
        needDocument(req, params[0], 'editor');
        return store.addVersion(document, { label, by: userId, path: snapshot, current: current() });
      } finally { rmSync(snapshot, {force:true}); }
    }],
    ['GET', /^\/api\/documents\/([^/]+)\/versions\/(\d+)\.docx$/, async (req, res, params) => {
      const { document } = needDocument(req, params[0], 'suggester');
      const entry = document.versions.find((v) => v.n === Number(params[1]));
      if (!entry) throw new HttpError(404, 'версия не найдена');
      const file = store.versionPath(document.id, entry.n);
      if (!existsSync(file)) throw new HttpError(404, 'файл не найден');
      const bytes = await readFile(file);
      needDocument(req, params[0], 'suggester');
      if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) {
        throw new HttpError(409, 'Файл не совпадает с сохранённой версией. Скачивание отменено.');
      }
      download(res, file, `${document.title}-${entry.n}.docx`, bytes);
    }],
    ['POST', /^\/api\/documents\/([^/]+)\/invites$/, async (req, res, params) => {
      jsonMutation(req);
      const { document, userId } = needDocument(req, params[0], 'editor');
      const { role = 'suggester' } = await readJson(req);
      const token = store.createInvite({ documentId: document.id, role, createdBy: userId });
      res.setHeader('cache-control', 'no-store');
      return { token, url: `${base(req)}/?invite=${token}`, role };
    }],
    ['GET', /^\/api\/documents\/([^/]+)\/invites$/, (req, res, params) => {
      const {document, userId} = needDocument(req, params[0], 'editor');
      res.setHeader('cache-control', 'no-store');
      return store.listInvites(document, userId).map(({token, ...invite}) => ({
        ...invite, url: token ? `${base(req)}/?invite=${encodeURIComponent(token)}` : null,
      }));
    }],
    ['DELETE', /^\/api\/documents\/([^/]+)\/invites\/([a-f0-9-]+)$/, (req, res, params) => {
      const {document, userId} = needDocument(req, params[0], 'editor');
      if (!store.revokeInvite(document, userId, params[1])) throw new HttpError(404, 'приглашение недоступно');
      send(res, 204, '');
    }],
    ['POST', /^\/api\/invites\/accept$/, async (req, res) => {
      jsonMutation(req);
      const userId = needUser(req).id;
      const invite = store.takeInvite((await readJson(req)).token);
      const document = invite && store.getDocument(invite.documentId);
      if (!document) throw new HttpError(404, 'приглашение недействительно');
      if (!store.hasRole(store.roleIn(document, userId), invite.role)) store.setMember(document, userId, invite.role);
      return view(document, userId);
    }],
    // вход по приглашению без учётной записи: создаёт пользователя, сессию и членство одним шагом
    ['POST', /^\/api\/invites\/redeem$/, async (req, res) => {
      jsonMutation(req);
      const { token, name } = await readJson(req);
      if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'нужно имя');
      const invite = store.takeInvite(token);
      const document = invite && store.getDocument(invite.documentId);
      if (!document) throw new HttpError(404, 'приглашение недействительно');
      const { user, token: loginKey } = store.createUser({ name: name.trim().slice(0, 100) });
      store.setMember(document, user.id, invite.role);
      res.setHeader('set-cookie', sessionCookie(auth.issueSession(user.id), secure(req)));
      return { user: store.publicUser(user), ...(config.issueLoginKeys && {loginKey}), document: view(document, user.id) };
    }],
    ['POST', /^\/api\/documents\/([^/]+)\/agent$/, async (req, res, params) => {
      jsonMutation(req);
      const { document, userId } = needDocument(req, params[0], 'editor');
      const id = store.agentFor(userId);
      if (!document.members[id]) store.setMember(document, id, 'suggester');
      return view(document, userId);
    }],
    ['DELETE', /^\/api\/documents\/([^/]+)\/members\/([^/]+)$/, async (req, res, params) => {
      const { document, userId } = needDocument(req, params[0], 'owner');
      store.removeMember(document, params[1]);
      return view(document, userId);
    }],
    ['DELETE', /^\/api\/documents\/([^/]+)\/agent$/, (req, res, params) => {
      const { document, userId } = needDocument(req, params[0], 'editor');
      const id = store.agentFor(userId);
      if (document.members[id]) store.removeMember(document, id);
      return view(document, userId);
    }],
  ];

  const serveStatic = (res, pathname) => {
    const file = normalize(join(config.webDist, pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(config.webDist) || !existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, 'страница не найдена');
    res.writeHead(200, { 'content-type': MIME[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream', 'content-security-policy': cspOf(config.frameAncestors), 'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    createReadStream(file).pipe(res);
  };

  // возвращает true, если запрос обработан (иначе запрос относится к комнатам или MCP)
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const pathname = stripBasePath(decodeURIComponent(url.pathname), config.basePath);
    if (req.method === 'GET' && pathname === '/license.txt') {
      const notices = ['NOTICE.md', 'LICENSE'].map(file => readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
      send(res, 200, notices.join('\n\n'));
      return true;
    }
    const page = (req.method === 'GET' || req.method === 'HEAD') && !pathname.startsWith('/api/') && !pathname.startsWith(config.collabPath) && !pathname.startsWith('/mcp');
    if (page) {
      try {
        serveStatic(res, pathname);
      } catch (error) {
        send(res, error.status ?? 500, error.message);
      }
      return true;
    }
    const route = routes.find(([method, pattern]) => method === req.method && pattern.test(pathname));
    if (!route) {
      if (pathname.startsWith('/api/')) send(res, 404, { error: 'маршрут не найден' });
      return pathname.startsWith('/api/');
    }
    try {
      const result = await route[2](req, res, route[1].exec(pathname).slice(1), url);
      if (result !== undefined) send(res, 200, result);
    } catch (error) {
      const status = error.status ?? 500;
      if (status >= 500) ctx.log(`HTTP ${req.method} ${pathname}: ${error.message}`);
      if (!res.headersSent) send(res, status, { error: error.message, code: error instanceof HttpError ? error.code : undefined });
      else res.end();
    }
    return true;
  };
}

export { ROLES };
