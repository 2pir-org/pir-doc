// Настройки πR Doc: каталог данных, порт, секреты. Секреты в журнал не пишутся.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const readSecret = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');
const writeSecret = (file, value) => writeFileSync(file, value, { mode: 0o600 });

/**
 * Базовый путь программы: префикс, под которым её видно снаружи.
 * Пустой путь — программа отвечает с корня. Непустой — без завершающей косой черты.
 * @param {string} value - значение из окружения.
 * @returns {string} нормализованный базовый путь.
 */
export function normalizeBasePath(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw === '/') return '';
  const withSlash = raw.startsWith('/') ? raw : '/' + raw;
  return withSlash.replace(/\/+$/, '');
}

/**
 * Каталог данных: путь из окружения обязан быть абсолютным — программа
 * запускается из разных мест, и относительный путь уводил бы данные не туда.
 * @param {object} env - окружение.
 * @returns {string} абсолютный путь каталога данных.
 */
export function resolveDataDir(env = process.env) {
  const raw = String(env.PIR_DOC_DATA ?? env.SVOD_DATA ?? '').trim();
  if (!raw) return resolve('data');
  if (!raw.startsWith('/')) throw new Error('PIR_DOC_DATA должен быть абсолютным путём: ' + raw);
  return resolve(raw);
}

/**
 * Снять базовый путь из пути запроса, если он там есть.
 * Путь без базового пути принимается как есть: портал префикс уже снял.
 * @param {string} pathname - путь запроса.
 * @param {string} basePath - базовый путь программы.
 * @returns {string} путь внутри программы.
 */
export function stripBasePath(pathname, basePath) {
  if (!basePath) return pathname;
  if (pathname === basePath) return '/';
  if (pathname.startsWith(basePath + '/')) return pathname.slice(basePath.length);
  return pathname;
}

export function loadConfig(env = process.env) {
  // Установленные службы могут ещё передавать прежние имена настроек.
  const legacy = Object.entries(env).filter(([key]) => key.startsWith('SVOD_'));
  if (legacy.length) {
    env = {...Object.fromEntries(legacy.map(([key, value]) => ['PIR_DOC_' + key.slice(5), value])), ...env};
  }
  const dataDir = resolveDataDir(env);
  const filesDir = join(dataDir, 'files');
  const roomsDir = join(dataDir, 'rooms');
  for (const dir of [dataDir, filesDir, roomsDir]) mkdirSync(dir, { recursive: true });

  // секрет подписи сессий и комната-токенов: из окружения, иначе из каталога данных, иначе создаётся один раз
  const secretFile = join(dataDir, '.secret');
  if (!env.PIR_DOC_SECRET && !readSecret(secretFile)) writeSecret(secretFile, randomBytes(32).toString('hex'));
  const secret = env.PIR_DOC_SECRET || readSecret(secretFile);

  // токен агента — им ИИ-агент (через MCP) входит в программу как участник с правом предложений
  const agentTokenFile = join(dataDir, '.agent-token');
  if (!env.PIR_DOC_AGENT_TOKEN && !readSecret(agentTokenFile)) writeSecret(agentTokenFile, `pir_doc_agent_${randomBytes(24).toString('base64url')}`);
  const agentToken = env.PIR_DOC_AGENT_TOKEN || readSecret(agentTokenFile);

  if (env.PIR_DOC_SSO_SECRET != null && (!env.PIR_DOC_SSO_SECRET.trim() ||
      [secret, agentToken].includes(env.PIR_DOC_SSO_SECRET))) {
    throw new Error('Для входа через портал нужен отдельный секрет.');
  }

  return {
    dataDir,
    filesDir,
    roomsDir,
    // слушаем только свою машину: программа внутри контура, наружу выходит портал
    host: env.PIR_DOC_HOST ?? '127.0.0.1',
    // 0 — свободный порт выбирает система; фактический порт сервер сообщает при старте
    port: Number(env.PIR_DOC_PORT ?? 8080),
    // базовый путь: под ним программу видно снаружи (портал, ссылка-приглашение, адрес комнаты)
    basePath: normalizeBasePath(env.PIR_DOC_BASE_PATH ?? ''),
    // кому программу разрешено встраивать в рамку: по умолчанию — никому
    frameAncestors: String(env.PIR_DOC_FRAME_ANCESTORS ?? "'none'").trim() || "'none'",
    publicUrl: (env.PIR_DOC_PUBLIC_URL ?? '').replace(/\/+$/, ''),
    secret,
    assertionSecret: env.PIR_DOC_SSO_SECRET || secret,
    agentToken,
    // Внешний портал может выдавать сеанс без выдачи постоянного ключа в браузер.
    issueLoginKeys: (env.PIR_DOC_ISSUE_LOGIN_KEYS ?? '1') === '1',
    agentName: env.PIR_DOC_AGENT_NAME ?? 'Агент',
    webDist: resolve(env.PIR_DOC_WEB_DIST ?? 'web/dist'),
    collabPath: '/collab',
    // срок действия приглашения и сессии входа
    inviteTtlMs: Number(env.PIR_DOC_INVITE_TTL_HOURS ?? 24 * 7) * 3600_000,
    sessionTtlMs: Number(env.PIR_DOC_SESSION_TTL_HOURS ?? 24 * 14) * 3600_000,
  };
}
