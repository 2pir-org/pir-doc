// Доступ: сессии по подписанной cookie, токены подключения к комнатам, чтение cookie и тела запроса.
import { createHmac, timingSafeEqual, randomUUID, randomBytes } from 'node:crypto';
import { AGENT_ID } from './store.mjs';

export const SESSION_COOKIE = 'pir_doc_session';

const sign = (secret, value) => createHmac('sha256', secret).update(value).digest('base64url');
const equal = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

export class Auth {
  constructor(config, store) {
    this.config = config;
    this.store = store;
    this.profiles = new Map();
    this.agents = new Map();
  }

  // Доверенный портал выдаёт изолированному клиенту только его собственные
  // полномочия. Постоянные ключи портала и программы остаются на сервере.
  issueProfile(claims) {
    const {sub, name, email} = claims;
    const user = this.store.upsertExternalUser({externalId:sub, name, email});
    const agent = this.store.profileAgent(user);
    const id = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    const agentToken = randomBytes(32).toString('base64url');
    this.profiles.set(id, {secret, agentToken, sub, name, email});
    this.agents.set(agentToken, {...agent, profile:id});
    return {id, secret, agentToken};
  }

  revokeProfile(id) {
    this.agents.delete(this.profiles.get(id)?.agentToken);
    this.profiles.delete(id);
    this.onRevoke?.(id);
  }

  userByToken(token) {
    return this.agents.get(token) ?? this.store.userByToken(token);
  }

  portalIdentity(assertion, profile) {
    if (profile === undefined) return verifyAssertion(this.config.assertionSecret, assertion);
    const grant = this.profiles.get(profile);
    if (!grant || verifyAssertion(grant.secret, assertion)?.sub !== grant.sub) return null;
    return {sub:grant.sub, name:grant.name, email:grant.email};
  }

  // сессия браузера: "<id>.<срок>" + подпись
  issueSession(userId, profile) {
    const exp = Date.now() + this.config.sessionTtlMs;
    const body = [userId, exp, ...(profile ? [profile] : [])].join('.');
    return body + '.' + sign(this.config.secret, body);
  }

  parseSession(value) {
    const parts = String(value ?? '').split('.');
    if (parts.length !== 3 && (parts.length !== 4 || !this.profiles.has(parts[2]))) return null;
    const sig = parts.pop();
    const [userId, exp, profile] = parts;
    if (!userId || !exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return null;
    if (!equal(sig, sign(this.config.secret, parts.join('.')))) return null;
    const user = this.store.userById(userId);
    return profile && user ? {...user, profile} : user;
  }

  // токен подключения участника к одной комнате: "<документ>.<участник>.<срок>" + подпись
  issueCollabToken(documentId, userId, ttlMs = 60_000, profile) {
    const exp = Date.now() + ttlMs;
    const body = [documentId, userId, exp, ...(profile ? [profile] : [])].join('.');
    return body + '.' + sign(this.config.secret, 'collab.' + body);
  }

  // билет агента: один на всё время работы сервера (процесс движка документов читает его из своего окружения);
  // право на конкретный документ проверяется при подключении по составу участников
  issueAgentTicket() {
    return `agent.${sign(this.config.secret, `agent.${AGENT_ID}`)}`;
  }

  verifyCollabToken(token, documentId) {
    const parts = String(token ?? '').split('.');
    if (parts.length === 2 && parts[0] === 'agent') {
      return equal(parts[1], sign(this.config.secret, `agent.${AGENT_ID}`)) ? { documentId, userId: AGENT_ID } : null;
    }
    if (parts.length !== 4 && (parts.length !== 5 || !this.profiles.has(parts[3]))) return null;
    const sig = parts.pop();
    const [doc, userId, exp, profile] = parts;
    if (doc !== documentId || !/^\d+$/.test(exp)) return null;
    if (Number(exp) < Date.now()) return null;
    if (!equal(sig, sign(this.config.secret, 'collab.' + parts.join('.')))) return null;
    return { documentId: doc, userId, ...(profile && {profile}) };
  }
}

// ---- вход по подписанному утверждению ----
//
// Утверждение выдаёт внешняя доверенная система (портал): подписанный общим
// секретом набор сведений о сотруднике. Формат: «<версия>.<данные>.<подпись»,
// где данные — JSON в base64url, подпись — HMAC-SHA256 от «<версия>.<данные>»
// в base64url. Срок (exp) — миллисекунды Unix.
export const ASSERTION_VERSION = 'v1';

/**
 * Подписать утверждение о сотруднике.
 * @param {string} secret - общий секрет.
 * @param {{sub: string, name?: string, email?: string, exp: number}} payload - сведения.
 * @returns {string} подписанное утверждение.
 */
export function signAssertion(secret, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const value = ASSERTION_VERSION + '.' + body;
  return value + '.' + sign(secret, value);
}

/**
 * Проверить утверждение о сотруднике.
 * @param {string} secret - общий секрет.
 * @param {string} value - утверждение.
 * @param {{now?: number}} [options] - текущее время (мс).
 * @returns {{sub: string, name: string, email: string, exp: number} | null} сведения или null.
 */
export function verifyAssertion(secret, value, {now = Date.now()} = {}) {
  const parts = String(value ?? '').split('.');
  if (parts.length !== 3) return null;
  const [version, body, sig] = parts;
  if (version !== ASSERTION_VERSION) return null;
  if (!equal(sig, sign(secret, version + '.' + body))) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  const sub = String(payload.sub ?? '').trim();
  const exp = Number(payload.exp ?? 0);
  if (!sub || !Number.isFinite(exp) || exp <= 0 || exp < now) return null;
  return {
    sub,
    name: String(payload.name ?? '').trim(),
    email: String(payload.email ?? '').trim(),
    exp,
  };
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function readSessionCookie(header) {
  const values = parseCookies(header);
  return values[SESSION_COOKIE] ?? values.svod_session;
}

export function clearSessionCookies(secure) {
  const expired = sessionCookie(null, secure);
  return [expired, expired.replace(/^pir_doc_session=/, 'svod_session=')];
}

export function sessionCookie(value, secure) {
  const parts = [`${SESSION_COOKIE}=${encodeURIComponent(value ?? '')}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (!value) parts.push('Max-Age=0');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// тело запроса с пределом размера
export function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(Object.assign(new Error('тело запроса слишком велико'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function readJson(req, limit = 1024 * 1024) {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw Object.assign(new Error('тело запроса — не JSON'), { status: 400 });
  }
}
