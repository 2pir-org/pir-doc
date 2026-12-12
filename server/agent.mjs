// Мост к движку документов SuperDoc (SDK, AGPL): агент читает документ комнаты, предлагает правки,
// ведёт ветки комментариев и сохраняет версии. Все записи агента — отслеживаемые изменения.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { SuperDocClient } from '@superdoc-dev/sdk';
import { AGENT_ID } from './store.mjs';

export class AgentError extends Error {
  constructor(message, code = 'AGENT_ERROR') {
    super(message);
    this.code = code;
  }
}

const notFound = (what) => new AgentError(`Не найдено в документе: ${what}`, 'NOT_FOUND');

export class AgentBridge {
  constructor({ config, auth, store, log }) {
    this.config = config;
    this.auth = auth;
    this.store = store;
    this.log = log;
    // адрес комнаты для движка: своя машина и фактический порт. Порт известен
    // только после прослушивания (при SVOD_PORT=0 его выбирает система), поэтому
    // адрес берётся в момент использования, а не при создании моста.
    this.opened = new Map();
    this.clientPromise = null;
  }

  /**
   * Адрес комнаты для движка документов.
   * @returns {string} адрес WebSocket комнаты.
   */
  get wsUrl() {
    return `ws://127.0.0.1:${this.config.port}${this.config.collabPath}`;
  }

  // На macOS бинарник движка приходит из npm с испорченной подписью и завершается системой при запуске
  // (проверено на superdoc-dev/sdk 1.23.3). Локальная ad-hoc-подпись код не меняет и запуск восстанавливает.
  repairHostSignature() {
    if (process.platform !== 'darwin') return;
    // бинарники движка лежат рядом с пакетом SDK: ищем их по путям разрешения, а не по соседнему каталогу
    const require = createRequire(import.meta.url);
    const roots = require.resolve.paths('@superdoc-dev/sdk') ?? [];
    for (const pkg of ['sdk-darwin-arm64', 'sdk-darwin-x64']) {
      for (const root of roots) {
        const bin = join(root, '@superdoc-dev', pkg, 'bin', 'superdoc');
        if (!existsSync(bin)) continue;
        try {
          execFileSync('codesign', ['--verify', bin], { stdio: 'pipe' });
        } catch {
          execFileSync('codesign', ['--force', '--sign', '-', bin], { stdio: 'pipe' });
          this.log('подпись бинарника движка документов восстановлена (ad-hoc)');
        }
      }
    }
  }

  client() {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const client = this.createClient(this.auth.issueAgentTicket(), {
          name: this.config.agentName, email: 'agent@svod.local',
        });
        await client.connect();
        return client;
      })().catch((error) => {
        this.clientPromise = null;
        throw error;
      });
    }
    return this.clientPromise;
  }

  createClient(token, { name, email }) {
    this.repairHostSignature();
    return new SuperDocClient({
      env: { ...process.env, SVOD_ROOM_TOKEN: token },
      user: { name, email },
      defaultChangeMode: 'tracked',
      requestTimeoutMs: 120_000,
      startupTimeoutMs: 90_000,
    });
  }

  collaboration(documentId) {
    return { providerType: 'hocuspocus', url: this.wsUrl, documentId, tokenEnv: 'SVOD_ROOM_TOKEN', syncTimeoutMs: 30_000 };
  }

  // открыть комнату документа (с затравкой из DOCX, если комната ещё пуста)
  async open(documentId, { seed = null } = {}) {
    const cached = this.opened.get(documentId);
    if (cached) return cached;
    const client = await this.client();
    const collaboration = this.collaboration(documentId);
    const doc = await client.open(seed ? { doc: seed, collaboration } : { collaboration });
    this.opened.set(documentId, doc);
    return doc;
  }

  async release(documentId) {
    const doc = this.opened.get(documentId);
    if (!doc) return;
    this.opened.delete(documentId);
    try {
      await doc.close({ discard: true });
    } catch (error) {
      this.log(`комната ${documentId}: не удалось аккуратно закрыть сессию — ${error.message}`);
    }
  }

  // создать комнату из исходного DOCX
  async seed(document) {
    await this.release(document.id);
    const doc = await this.open(document.id, { seed: this.store.sourcePath(document.id) });
    const text = await doc.getText();
    await this.release(document.id);
    document.seeded = true;
    this.store.touch(document);
    return text.length;
  }

  // открыть комнату документа, создав её при первом обращении
  async ensureRoom(document) {
    if (!document.seeded) await this.seed(document);
    return this.open(document.id);
  }

  // текущее состояние комнаты как DOCX-файл (с правками и комментариями)
  async snapshot(documentId, dir, editor) {
    const out = join(dir, `${randomUUID()}.docx`);
    if (!editor) {
      const doc = await this.open(documentId);
      await doc.save({ out });
      return out;
    }

    // Версию сохраняет допущенный редактор. Билет ограничен одним документом и не даёт прав агенту.
    const token = this.auth.issueCollabToken(documentId, editor.id, 120_000);
    const client = this.createClient(token, editor);
    try {
      await client.connect();
      const doc = await client.open({ collaboration: this.collaboration(documentId) });
      await doc.save({ out });
      return out;
    } finally {
      await client.dispose().catch(() => {});
    }
  }

  async dispose() {
    for (const id of [...this.opened.keys()]) await this.release(id);
    if (this.clientPromise) {
      const client = await this.clientPromise.catch(() => null);
      this.clientPromise = null;
      if (client) await client.dispose().catch(() => {});
    }
  }

  // ---- операции агента ----

  async read(document) {
    const doc = await this.ensureRoom(document);
    const [text, changes, comments] = [await doc.getText(), await doc.trackChanges.list(), await doc.comments.list()];
    return {
      document: { id: document.id, title: document.title },
      text,
      suggestions: changes.items.map(suggestionView),
      // открытые ветки; закрытые не мешают агенту, но и не требуют ответа
      comments: comments.items.filter((c) => !c.trackedChange && c.status !== 'resolved').map(commentView),
    };
  }

  async find(document, pattern) {
    const doc = await this.ensureRoom(document);
    const found = await doc.query.match({ select: { type: 'text', pattern, mode: 'contains' } });
    return found.items.map((item) => ({
      blockId: item.target?.start?.blockId,
      start: item.target?.start?.offset,
      end: item.target?.end?.offset,
      snippet: item.snippet,
    }));
  }

  // заменить фрагмент; пояснение (если есть) крепится соседним неизменённым текстом —
  // комментарий внутри самой правки редактор показывает строкой правки, а не текстом
  async suggestReplace(document, { find, replace, comment }) {
    const doc = await this.ensureRoom(document);
    const match = await this.#singleMatch(doc, find);
    const anchor = this.#anchorBefore(match);
    const result = await doc.replace({ target: match.target, text: replace, changeMode: 'tracked' });
    if (!result?.receipt?.success) throw new AgentError('Движок документов не выполнил замену');
    const commentId = comment ? (await this.#comment(doc, anchor, comment)).id : null;
    return { replaced: find, with: replace, blockId: match.target.start?.blockId, commentId };
  }

  // вставить текст сразу после фрагмента; пояснение крепится к самому фрагменту
  async suggestInsert(document, { after, text, comment }) {
    const doc = await this.ensureRoom(document);
    const match = await this.#singleMatch(doc, after);
    const end = match.target.end;
    const point = { kind: 'selection', start: { kind: 'text', blockId: end.blockId, offset: end.offset }, end: { kind: 'text', blockId: end.blockId, offset: end.offset } };
    const result = await doc.insert({ target: point, value: text, changeMode: 'tracked' });
    if (!result?.receipt?.success) throw new AgentError('Движок документов не выполнил вставку');
    const commentId = comment ? (await this.#comment(doc, match.target, comment)).id : null;
    return { inserted: text, after, blockId: end.blockId, commentId };
  }

  async addComment(document, { find, text }) {
    const doc = await this.ensureRoom(document);
    const found = await this.#singleMatch(doc, find);
    const created = await this.#comment(doc, this.#selection(found), text);
    return { commentId: created.id, anchoredTo: found.snippet ?? find };
  }

  async reply(document, { commentId, text }) {
    const doc = await this.ensureRoom(document);
    const created = await doc.comments.create({ parentId: commentId, text, changeMode: 'direct' });
    if (!created?.success) throw new AgentError('Движок документов не добавил ответ в ветку');
    return { commentId: created.id, parentId: commentId };
  }

  async resolve(document, { commentId }) {
    const doc = await this.ensureRoom(document);
    await doc.comments.patch({ id: commentId, status: 'resolved', changeMode: 'direct' });
    const current = (await doc.comments.list()).items.find((c) => c.id === commentId);
    if (current?.status !== 'resolved') throw new AgentError('Движок документов не закрыл ветку');
    return { commentId, status: 'resolved' };
  }

  async listComments(document, { includeResolved = false }) {
    const doc = await this.ensureRoom(document);
    const list = await doc.comments.list();
    // служебные записи-привязки самих правок (trackedChange) веткой комментария не считаются
    return list.items.filter((c) => !c.trackedChange && (includeResolved || c.status !== 'resolved')).map(commentView);
  }

  async listSuggestions(document) {
    const doc = await this.ensureRoom(document);
    return (await doc.trackChanges.list()).items.map(suggestionView);
  }

  // ---- служебное ----

  async #singleMatch(doc, pattern) {
    const found = await doc.query.match({ select: { type: 'text', pattern, mode: 'contains' } });
    if (!found.items.length) throw notFound(pattern);
    if (found.items.length > 1) throw new AgentError(`Фрагмент встречается ${found.items.length} раза — укажите более длинный отрывок: ${pattern}`, 'AMBIGUOUS');
    return found.items[0];
  }

  #selection(match) {
    return match.target;
  }

  // неизменённый текст того же абзаца перед фрагментом; если его нет — сам фрагмент
  #anchorBefore(match) {
    const { start } = match.target;
    if (start.offset >= 4) {
      return { kind: 'selection', start: { kind: 'text', blockId: start.blockId, offset: 0 }, end: { kind: 'text', blockId: start.blockId, offset: start.offset } };
    }
    return match.target;
  }

  async #comment(doc, target, text) {
    const created = await doc.comments.create({ target, text, changeMode: 'direct' });
    if (!created?.success) throw new AgentError('Движок документов не добавил комментарий');
    return created;
  }
}

function commentView(c) {
  return { id: c.id, parentId: c.parentCommentId ?? null, author: c.creatorName, text: c.text, anchoredText: c.anchoredText, status: c.status, createdAt: c.createdTime ? new Date(c.createdTime).toISOString() : null };
}

function suggestionView(c) {
  return { id: c.id, type: c.type, author: c.author, excerpt: c.excerpt, date: c.date };
}

// агент допущен к документу?
export function agentMay(store, document) {
  return document.members[AGENT_ID] === 'suggester';
}
