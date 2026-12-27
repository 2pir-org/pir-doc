// Хранилище: документы с версиями, пользователи, приглашения. JSON-файлы с атомарной записью; DOCX и состояния комнат — файлами.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROLES = ['owner', 'editor', 'suggester', 'viewer'];
const ROLE_RANK = { viewer: 0, suggester: 1, editor: 2, owner: 3 };
export const AGENT_ID = 'agent';
export const isAgentId = id => id === AGENT_ID || id.startsWith('agent:');

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const newToken = (prefix) => `${prefix}_${randomBytes(24).toString('base64url')}`;

class JsonFile {
  constructor(path, initial) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : structuredClone(initial);
  }
  save() {
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.data, null, 1));
    renameSync(`${this.path}.tmp`, this.path);
  }
}

export class Store {
  constructor(config) {
    this.config = config;
    this.documents = new JsonFile(join(config.dataDir, 'documents.json'), {});
    this.users = new JsonFile(join(config.dataDir, 'users.json'), {});
    this.invites = new JsonFile(join(config.dataDir, 'invites.json'), {});
  }

  // ---- пользователи ----
  createUser({ name, email = '', externalId = null }) {
    const user = { id: randomUUID(), name, email, createdAt: new Date().toISOString() };
    if (externalId) user.externalId = String(externalId);
    const token = newToken('pir-doc');
    this.users.data[user.id] = { ...user, tokenHash: sha256(token) };
    this.users.save();
    return { user, token };
  }

  // сотрудник внешней системы: ключ идентичности (SSO, лицензия) хранится рядом с пользователем
  userByExternalId(externalId) {
    const key = String(externalId ?? '').trim();
    if (!key) return null;
    return Object.values(this.users.data).find((u) => u.externalId === key) ?? null;
  }

  // найти сотрудника по ключу идентичности или создать его; имя и почта обновляются, если изменились
  upsertExternalUser({ externalId, name, email = '' }) {
    const key = String(externalId ?? '').trim();
    if (!key) throw new Error('не указан ключ идентичности');
    const found = this.userByExternalId(key);
    if (!found) {
      const { user } = this.createUser({ name: String(name ?? '').trim() || key, email, externalId: key });
      return user;
    }
    const display = String(name ?? '').trim();
    if ((display && found.name !== display) || (email && found.email !== email)) {
      found.name = display || found.name;
      found.email = email || found.email;
      this.users.save();
    }
    return found;
  }

  // встроенный участник «агент»: входит токеном агента, действует только там, куда его добавили
  ensureAgent(name) {
    const tokenHash = sha256(this.config.agentToken);
    const current = this.users.data[AGENT_ID];
    if (current && current.name === name && current.tokenHash === tokenHash) return this.publicUser(current);
    this.users.data[AGENT_ID] = { id: AGENT_ID, name, email: 'agent@pir-doc.local', createdAt: current?.createdAt ?? new Date().toISOString(), agent: true, tokenHash };
    this.users.save();
    return this.publicUser(this.users.data[AGENT_ID]);
  }

  // У каждого профиля свой участник с отдельным списком документов.
  // В файлах нет ключей временного профиля.
  profileAgent(user) {
    const id = 'agent:' + user.id;
    if (!this.users.data[id]) {
      this.users.data[id] = {id, name:this.config.agentName + ' (' + user.name + ')',
        agent:true, email:id.slice(6) + '@pir-doc.local', createdAt:new Date().toISOString()};
      this.users.save();
    }
    return this.users.data[id];
  }

  agentFor(userId) {
    if (isAgentId(userId)) return userId;
    return this.users.data['agent:' + userId]?.id ?? AGENT_ID;
  }

  userById(id) {
    return this.users.data[id] ?? null;
  }

  userByToken(token) {
    if (!token) return null;
    const tokenHash = sha256(token);
    return Object.values(this.users.data).find((u) => u.tokenHash === tokenHash) ?? null;
  }

  publicUser(user) {
    if (!user) return null;
    const { id, name, email, agent } = user;
    return agent ? { id, name, email, agent: true } : { id, name, email };
  }

  // ---- документы ----
  getDocument(id) {
    return this.documents.data[id] ?? null;
  }

  roleIn(document, userId) {
    return document?.members?.[userId] ?? null;
  }

  // имеет ли роль не меньшие права, чем minRole
  hasRole(role, minRole) {
    return ROLE_RANK[role] >= ROLE_RANK[minRole];
  }

  listDocuments(userId) {
    return Object.values(this.documents.data)
      .filter((doc) => doc.members[userId])
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  docDir(id) {
    return join(this.config.filesDir, id);
  }

  sourcePath(id) {
    return join(this.docDir(id), 'source.docx');
  }

  versionPath(id, n) {
    return join(this.docDir(id), `v-${String(n).padStart(4, '0')}.docx`);
  }

  roomPath(id) {
    return join(this.config.roomsDir, `${id}.bin`);
  }

  createDocument({ title, ownerId, tempDocx, reviewKey }) {
    const id = randomUUID();
    mkdirSync(this.docDir(id), { recursive: true });
    const target = this.sourcePath(id);
    copyFileSync(tempDocx, target);
    const bytes = readFileSync(target);
    const now = new Date().toISOString();
    this.documents.data[id] = {
      id,
      title,
      createdAt: now,
      updatedAt: now,
      createdBy: ownerId,
      members: { [ownerId]: 'owner' },
      // комната создаётся при первом обращении из исходного DOCX
      seeded: false,
      versions: [],
      source: { bytes: bytes.length, sha256: sha256(bytes) },
      ...(reviewKey ? {reviewKey} : {}),
    };
    this.documents.save();
    return this.documents.data[id];
  }

  touch(document) {
    document.updatedAt = new Date().toISOString();
    this.documents.save();
  }

  setMember(document, userId, role) {
    if (!ROLES.includes(role)) throw new Error(`неизвестная роль: ${role}`);
    document.members[userId] = role;
    this.touch(document);
  }

  removeMember(document, userId) {
    if (document.members[userId] === 'owner') throw new Error('владельца нельзя удалить из участников');
    delete document.members[userId];
    const personalAgent = 'agent:' + userId;
    if (!isAgentId(userId) && document.members[personalAgent] !== 'owner') delete document.members[personalAgent];
    this.onRemove?.(document.id, userId);
    this.touch(document);
  }

  // Запись приходит по HTTP или вместе с правкой через комнату. Право
  // создать её задаёт только серверная бронь для конкретного замечания.
  recordReview(document, claim, input) {
    if (!claim || !input || !this.hasRole(this.roleIn(document, claim.userId), 'suggester')) return null;
    const {sourceSha, ids, blockId, blockIds, before, after, version, runId, findingId} = input;
    const text = (value, limit) => typeof value === 'string' && value.length <= limit;
    if (blockIds !== undefined && (!Array.isArray(blockIds) || blockIds[0] !== blockId ||
        blockIds.length > 200 || !blockIds.every(id => text(id, 240) && id))) return null;
    if (claim.id !== input.claim || claim.runId !== runId || claim.findingId !== findingId ||
        sourceSha !== claim.sourceSha || !text(blockId, 240) || !blockId || !Array.isArray(ids) ||
        !ids.length || ids.length > 200 || !ids.every(id => text(id, 240) && id) ||
        !text(before, 32000) || !text(after, 32000) || before === after || !Array.isArray(version) ||
        version.length !== 2 || !version.every(n => Number.isSafeInteger(n) && n > 0)) return null;
    const links = document.reviewLinks ?? [];
    if (links.some(link => link.runId === runId && link.findingId === findingId)) return null;
    const link = {runId, findingId, status: 'pending', ids: [...new Set(ids)], blockId, ...(blockIds && {blockIds}), before, after,
      version, claim: claim.id, createdBy: claim.userId};
    document.reviewLinks = [...links, link];
    document.reviewClaims = document.reviewClaims.filter(item => item !== claim);
    this.touch(document);
    return link;
  }

  restoreReviewLinks(id, room) {
    const doc = this.getDocument(id);
    if (!doc?.reviewClaims?.length) return;
    const journal = room.getMap('review-recovery');
    for (const claim of doc.reviewClaims) this.recordReview(doc, claim, journal.get(claim.id));
  }

  deleteDocument(document) {
    const dir = this.docDir(document.id);
    if (existsSync(dir)) for (const name of ['source.docx', ...document.versions.map((v) => `v-${String(v.n).padStart(4, '0')}.docx`)]) {
      const file = join(dir, name);
      if (existsSync(file)) unlinkSync(file);
    }
    const room = this.roomPath(document.id);
    if (existsSync(room)) unlinkSync(room);
    delete this.documents.data[document.id];
    this.onDelete?.(document.id);
    this.documents.save();
  }

  addVersion(document, { label, by, path, current = false }) {
    const bytes = readFileSync(path);
    const n = (document.versions.at(-1)?.n ?? 0) + 1;
    renameSync(path, this.versionPath(document.id, n));
    document.versions.push({ n, label: label || `Версия ${n}`, createdAt: new Date().toISOString(), createdBy: by, bytes: bytes.length, sha256: sha256(bytes) });
    document.currentVersion = current ? n : null;
    this.touch(document);
    return document.versions.at(-1);
  }

  // ---- приглашения ----
  #inviteToken(id, prefix = 'pir-doc-invite:') {
    const signature = createHmac('sha256', this.config.secret).update(prefix + id).digest('base64url');
    return `invite_${id}.${signature}`;
  }

  createInvite({ documentId, role, createdBy }) {
    if (!ROLES.includes(role) || role === 'owner') throw new Error('пригласить можно только редактором, с правом предложений или наблюдателем');
    const id = randomUUID();
    const token = this.#inviteToken(id);
    const createdAt = Date.now();
    this.invites.data[sha256(token)] = { id, documentId, role, createdBy, createdAt, expiresAt: createdAt + this.config.inviteTtlMs };
    this.invites.save();
    return token;
  }

  #canManageInvite(invite, document, userId) {
    const role = this.roleIn(document, userId);
    return invite.documentId === document.id && invite.expiresAt > Date.now()
      && (role === 'owner' || (role === 'editor' && invite.createdBy === userId));
  }

  listInvites(document, userId) {
    return Object.entries(this.invites.data)
      .filter(([, invite]) => this.#canManageInvite(invite, document, userId)
        && this.hasRole(this.roleIn(document, invite.createdBy), 'editor'))
      .sort(([, a], [, b]) => b.createdAt - a.createdAt)
      .map(([key, {id, role, createdAt, expiresAt}]) => {
        let token = id && this.#inviteToken(id);
        // Старую ссылку можно показать только при совпадении с сохранённым отпечатком.
        if (token && sha256(token) !== key) token = this.#inviteToken(id, 'svod-invite:');
        return {id: id ?? key, role, createdAt, expiresAt, token: token && sha256(token) === key ? token : null};
      });
  }

  revokeInvite(document, userId, id) {
    const record = Object.entries(this.invites.data)
      .find(([key, invite]) => (invite.id ?? key) === id && this.#canManageInvite(invite, document, userId));
    if (!record) return false;
    delete this.invites.data[record[0]];
    this.invites.save();
    return true;
  }

  takeInvite(token) {
    const key = sha256(token ?? '');
    const invite = this.invites.data[key];
    if (!invite) return null;
    delete this.invites.data[key];
    this.invites.save();
    if (invite.expiresAt <= Date.now()) return null;
    if (!this.hasRole(this.roleIn(this.getDocument(invite.documentId), invite.createdBy), 'editor')) return null;
    return invite;
  }
}

// краткое представление документа для списков; names — id участника → имя
export function summarize(document, names, userId) {
  const members = Object.entries(document.members).map(([id, role]) => ({ id, role, name: names.get(id) ?? id, agent: isAgentId(id) }));
  return { id: document.id, title: document.title, createdAt: document.createdAt, updatedAt: document.updatedAt, myRole: document.members[userId] ?? null, members, versions: document.versions.length };
}

export { existsSync };
