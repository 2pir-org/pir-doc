// Настройки «Свода»: каталог данных, порт, секреты. Секреты в журнал не пишутся.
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
  const raw = String(env.SVOD_DATA ?? '').trim();
  if (!raw) return resolve('data');
  if (!raw.startsWith('/')) throw new Error('SVOD_DATA должен быть абсолютным путём: ' + raw);
  return resolve(raw);
}

/**
 * Снять базовый путь из пути запроса, если он там есть.
 * Путь без базового пути принимается как есть: портал DSH префикс уже снял.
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
  const dataDir = resolveDataDir(env);
  const filesDir = join(dataDir, 'files');
  const roomsDir = join(dataDir, 'rooms');
  for (const dir of [dataDir, filesDir, roomsDir]) mkdirSync(dir, { recursive: true });

  // секрет подписи сессий и комната-токенов: из окружения, иначе из каталога данных, иначе создаётся один раз
  const secretFile = join(dataDir, '.secret');
  if (!env.SVOD_SECRET && !readSecret(secretFile)) writeSecret(secretFile, randomBytes(32).toString('hex'));
  const secret = env.SVOD_SECRET || readSecret(secretFile);

  // токен агента — им ИИ-агент (через MCP) входит в программу как участник с правом предложений
  const agentTokenFile = join(dataDir, '.agent-token');
  if (!env.SVOD_AGENT_TOKEN && !readSecret(agentTokenFile)) writeSecret(agentTokenFile, `svod_agent_${randomBytes(24).toString('base64url')}`);
  const agentToken = env.SVOD_AGENT_TOKEN || readSecret(agentTokenFile);

  return {
    dataDir,
    filesDir,
    roomsDir,
    // слушаем только свою машину: программа внутри контура, наружу выходит порт DSH
    host: env.SVOD_HOST ?? '127.0.0.1',
    // 0 — свободный порт выбирает система; фактический порт сервер сообщает при старте
    port: Number(env.SVOD_PORT ?? 8080),
    // базовый путь: под ним программу видно снаружи (портал DSH, ссылка-приглашение, адрес комнаты)
    basePath: normalizeBasePath(env.SVOD_BASE_PATH ?? ''),
    // кому программу разрешено встраивать в рамку: по умолчанию — никому
    frameAncestors: String(env.SVOD_FRAME_ANCESTORS ?? "'none'").trim() || "'none'",
    publicUrl: (env.SVOD_PUBLIC_URL ?? '').replace(/\/+$/, ''),
    secret,
    agentToken,
    agentName: env.SVOD_AGENT_NAME ?? 'Агент',
    webDist: resolve(env.SVOD_WEB_DIST ?? 'web/dist'),
    collabPath: '/collab',
    // срок действия приглашения и сессии входа
    inviteTtlMs: Number(env.SVOD_INVITE_TTL_HOURS ?? 24 * 7) * 3600_000,
    sessionTtlMs: Number(env.SVOD_SESSION_TTL_HOURS ?? 24 * 14) * 3600_000,
  };
}
