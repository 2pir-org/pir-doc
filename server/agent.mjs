// Мост к движку документов SuperDoc (SDK, AGPL): агент читает документ комнаты, предлагает правки,
// ведёт ветки комментариев и сохраняет версии. Все записи агента — отслеживаемые изменения.
import { exportComments } from './export.mjs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, constants } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { SuperDocClient } from '@superdoc-dev/sdk';
import { Editor } from 'superdoc/super-editor';
import * as Y from 'yjs';
import { isDiscussion, prepareChange, matchParagraphs, prepareParagraphs } from './changes.mjs';

export class AgentError extends Error {
  constructor(message, code = 'AGENT_ERROR') {
    super(message);
    this.code = code;
  }
}

const notFound = (what) => new AgentError(`Не найдено в документе: ${what}`, 'NOT_FOUND');

// Каждый процесс владеет только своими каталогами. После аварии подбираем
// их при запуске, сохраняя каталоги других работающих экземпляров.
const activeStates = new Set();
function cleanupStoppedClients(dataDir, log) {
  for (const entry of readdirSync(dataDir, {withFileTypes:true})) {
    if (!entry.isDirectory() || !/^\.pir-doc-sdk-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const state = join(dataDir, entry.name);
    const marker = join(state, '.pir-doc-owner');
    if (activeStates.has(state) || !existsSync(marker)) continue;
    try {
      if (!lstatSync(marker).isFile()) continue;
      const pid = Number(readFileSync(marker, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) continue;
      if (pid !== process.pid) {
        try { process.kill(pid, 0); continue; }
        catch (error) { if (error.code !== 'ESRCH') continue; }
      }
      rmSync(state, {recursive:true, force:true});
    } catch { log('Не удалось убрать каталог завершённого процесса SDK.'); }
  }
}

// До 0.1.4 сохранение версии через HTTP оставляло закрытые копии в общем
// каталоге CLI. Удаляем только собственные завершённые снимки этого хранилища.
// Путь из metadata.json служит для сверки и никогда не передаётся в rmSync.
export function cleanupSessionCopies(dataDir, log) {
  cleanupStoppedClients(dataDir, log);
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
  const states = new Set([join(dataDir, '.superdoc-cli', 'state', 'v1'),
    resolve(process.env.SUPERDOC_CLI_STATE_DIR || join(homedir(), '.superdoc-cli', 'state', 'v1'))]);
  for (const state of states) {
    const contexts = join(state, 'contexts');
    if (!existsSync(contexts)) continue;
    try {
      if (!lstatSync(contexts).isDirectory()) continue;
      for (const entry of readdirSync(contexts, {withFileTypes:true})) {
        if (!entry.isDirectory() || !/^blank-[0-9a-f]{6}$/.test(entry.name)) continue;
        const dir = join(contexts, entry.name);
        try {
          const files = readdirSync(dir, {withFileTypes:true});
          if (files.some(file => !file.isFile() ||
            !['original.docx', 'working.docx', 'metadata.json'].includes(file.name))) continue;
          const meta = JSON.parse(readFileSync(join(dir, 'metadata.json'), 'utf8'));
          const room = meta.collaboration;
          if (meta.contextId !== entry.name || meta.sessionType !== 'collab' || meta.dirty !== false ||
              room?.providerType !== 'hocuspocus' || room.tokenEnv !== 'PIR_DOC_ROOM_TOKEN' ||
              !uuid.test(room.documentId) || meta.workingDocPath !== join(dir, 'working.docx') ||
              typeof meta.sourcePath !== 'string' || dirname(meta.sourcePath) !== dataDir ||
              !meta.sourcePath.endsWith('.docx') || !uuid.test(basename(meta.sourcePath, '.docx')) ||
              existsSync(meta.sourcePath)) continue;
          rmSync(dir, {recursive:true, force:true});
        } catch { log('Не удалось проверить рабочую копию SDK.'); }
      }
    } catch { log('Не удалось проверить каталог рабочих копий SDK.'); }
  }
}

export class AgentBridge {
  constructor({ config, auth, store, log, rooms }) {
    this.rooms = rooms;
    this.config = config;
    this.auth = auth;
    this.store = store;
    this.log = log;
    // адрес комнаты для движка: своя машина и фактический порт. Порт известен
    // только после прослушивания (при PIR_DOC_PORT=0 его выбирает система), поэтому
    // адрес берётся в момент использования, а не при создании моста.
    this.opened = new Map();
    this.operations = new Map();
    this.clientPromise = null;
  }

  // У каждого документа своя очередь для всех MCP-сессий. Закрываем
  // редактор после операции, чтобы не удерживать в памяти старые комнаты.
  async run(id, operation) {
    const previous = this.operations.get(id);
    const pending = Promise.resolve(previous).catch(() => {}).then(async () => {
      try { return await operation(); }
      finally { await this.release(id); }
    });
    this.operations.set(id, pending);
    try { return await pending; }
    finally { if (this.operations.get(id) === pending) this.operations.delete(id); }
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
          // Несколько процессов могут впервые открыть документы одновременно.
          // Подписываем отдельную копию и атомарно заменяем исходный файл после проверки.
          const staged = bin + '.' + randomUUID();
          copyFileSync(bin, staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
          try {
            execFileSync('codesign', ['--force', '--sign', '-', staged], { stdio: 'pipe' });
            execFileSync('codesign', ['--verify', staged], { stdio: 'pipe' });
            renameSync(staged, bin);
          } finally {
            rmSync(staged, {force:true});
          }
          this.log('подпись бинарника движка документов восстановлена (ad-hoc)');
        }
      }
    }
  }

  async client(documentId) {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const ticket = this.actor ? this.auth.issueCollabToken(documentId, this.actor.id, 120000, this.actor.profile)
          : this.auth.issueAgentTicket();
        return this.connectClient(ticket, this.actor ?? {
          name: this.config.agentName, email: 'agent@pir-doc.local',
        });
      })().catch((error) => {
        this.clientPromise = null;
        throw error;
      });
    }
    return (await this.clientPromise).client;
  }

  // У каждого процесса SDK свой закрытый каталог. Даже неудачное открытие
  // или аварийное завершение SDK не оставляет копий в профиле пользователя.
  async connectClient(token, { name, email }) {
    this.repairHostSignature();
    const state = mkdtempSync(join(this.config.dataDir, '.pir-doc-sdk-'));
    activeStates.add(state);
    let client;
    const dispose = async () => {
      try { await client?.dispose(); }
      catch { this.log('Не удалось штатно завершить процесс SDK.'); }
      finally {
        activeStates.delete(state);
        rmSync(state, {recursive:true, force:true});
      }
    };
    try {
      writeFileSync(join(state, '.pir-doc-owner'), String(process.pid), {flag:'wx'});
      client = new SuperDocClient({
        env: { ...process.env, PIR_DOC_ROOM_TOKEN: token, SUPERDOC_CLI_STATE_DIR: state },
        user: { name, email },
        defaultChangeMode: 'tracked',
        requestTimeoutMs: 120_000,
        startupTimeoutMs: 90_000,
      });
      await client.connect();
      return {client, state, dispose};
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  collaboration(documentId) {
    return { providerType: 'hocuspocus', url: this.wsUrl, documentId, tokenEnv: 'PIR_DOC_ROOM_TOKEN', syncTimeoutMs: 30_000 };
  }

  // открыть комнату документа (с затравкой из DOCX, если комната ещё пуста)
  async open(documentId, { seed = null } = {}) {
    const cached = this.opened.get(documentId);
    if (cached) return cached;
    const client = await this.client(documentId);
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
    let text;
    try {
      text = await doc.getText();
      const changes = await allItems(doc.trackChanges);
      const comments = await allItems(doc.comments);
      if (changes.length || comments.length) {
        this.rooms.initializeThreads(document, room => restoreThreads(room, document.id, changes, comments));
      }
    } finally { await this.release(document.id); }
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
    try {
      if (editor) {
        // Отдельный билет и временная копия одного документа. Выдаём
        // снимок только после закрытия комнаты и удаления состояния SDK.
        const token = this.auth.issueCollabToken(documentId, editor.id, 120_000, editor.profile);
        const {client, state, dispose} = await this.connectClient(token, editor);
        let bytes;
        try {
          const doc = await client.open({collaboration:this.collaboration(documentId)});
          const file = join(state, 'version.docx');
          try {
            await doc.save({out:file});
            bytes = readFileSync(file);
          } finally { await doc.close({discard:true}); }
        } finally { await dispose(); }
        writeFileSync(out, exportComments(bytes), {mode:0o600});
      } else {
        const doc = await this.open(documentId);
        await doc.save({out});
        writeFileSync(out, exportComments(readFileSync(out)));
      }
      return out;
    } catch (error) {
      rmSync(out, {force:true});
      throw error;
    }
  }

  async dispose() {
    for (const id of [...this.opened.keys()]) await this.release(id);
    if (this.clientPromise) {
      const session = await this.clientPromise.catch(() => null);
      this.clientPromise = null;
      await session?.dispose();
    }
  }

  // ---- операции агента ----

  async read(document) {
    const doc = await this.ensureRoom(document);
    const text = await doc.getText();
    const changes = await allItems(doc.trackChanges);
    const comments = await allItems(doc.comments);
    return {
      document: { id: document.id, title: document.title },
      text,
      suggestions: changes.map(suggestionView),
      // открытые ветки; закрытые не мешают агенту, но и не требуют ответа
      comments: discussions(comments, changes),
    };
  }

  async find(document, pattern) {
    const doc = await this.ensureRoom(document);
    const found = await textMatches(doc, pattern);
    return found.items.map((item) => ({
      blockId: item.target?.start?.blockId,
      start: item.target?.start?.offset,
      end: item.target?.end?.offset,
      snippet: item.snippet,
    }));
  }

  async suggestReplace(document, { find, replace, comment, blockId, start }) {
    const change = await this.#propose(document, find, replace, comment, false, {blockId, start});
    return { replaced: find, with: replace, ...change };
  }

  async suggestInsert(document, { after, text, comment, blockId, start }) {
    const change = await this.#propose(document, after, text, comment, true, {blockId, start});
    return { inserted: text, after, ...change };
  }

  async addComment(document, { find, text, blockId, start }) {
    const doc = await this.ensureRoom(document);
    const found = await this.#singleMatch(doc, find, {blockId, start});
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
    const current = (await allItems(doc.comments)).find((c) => c.id === commentId);
    if (current?.status !== 'resolved') throw new AgentError('Движок документов не закрыл ветку');
    return { commentId, status: 'resolved' };
  }

  async listComments(document, { includeResolved = false }) {
    const doc = await this.ensureRoom(document);
    const list = await allItems(doc.comments);
    return discussions(list, await allItems(doc.trackChanges), includeResolved);
  }

  async listSuggestions(document) {
    const doc = await this.ensureRoom(document);
    return (await allItems(doc.trackChanges)).map(suggestionView);
  }

  // ---- служебное ----

  async #singleMatch(doc, pattern, {blockId, start} = {}) {
    if (start !== undefined && !blockId) throw new AgentError('Вместе с позицией укажите абзац из find_text.');
    const within = blockId ? {kind: 'block', nodeType: 'paragraph', nodeId: blockId} : undefined;
    const found = await textMatches(doc, pattern, within, start === undefined ? 2 : Infinity);
    if (start !== undefined) {
      const exact = found.items.filter(item => item.target?.start.blockId === blockId && item.target.start.offset === start);
      if (exact.length !== 1) throw new AgentError('Позиция изменилась. Повторите find_text.');
      return exact[0];
    }
    if (!found.items.length) throw notFound(pattern);
    if (found.items.length > 1 || found.total > 1) throw new AgentError('Фрагмент встречается несколько раз. Укажите более длинный отрывок.', 'AMBIGUOUS');
    return found.items[0];
  }

  #selection(match) {
    return match.target;
  }

  async #propose(document, original, text, comment, insert, address) {
    if (address.start !== undefined && !address.blockId) throw new AgentError('Укажите абзац из find_text.');
    let initial;
    if (!document.seeded) await this.seed(document);
    await this.release(document.id);
    try {
      return await this.rooms.changeAsAgent(document.id, async ydoc => {
        // Исходный пакет задаёт стили и ресурсы, актуальный текст берётся из Yjs.
        const events = [];
        const editor = await Editor.open(readFileSync(this.store.sourcePath(document.id)), {
          documentId: document.id, onCommentsUpdate: event => events.push(event),
          ydoc, collaborationIsReady: true, isHeadless: true, isCommentsEnabled: true,
          documentMode: 'suggesting', telemetry: {enabled: false},
          user: {name: this.config.agentName, email: 'agent@pir-doc.local'},
        });
        try {
          const api = editor.doc;
          const multi = !insert && original.includes('\n');
          const blocks = multi ? matchParagraphs(editor, original, address) :
            [{target: (await this.#singleMatch(api, original, address)).target, original}];
          // Повторная подготовка допустима только на тех же неизменённых абзацах.
          const ids = new Set(blocks.map(b => b.target.start.blockId));
          const nodes = [];
          editor.state.doc.descendants(node => {
            if (node.isTextblock && (ids.has(node.attrs.paraId) || ids.has(node.attrs.sdBlockId))) nodes.push(node.toJSON());
          });
          const fingerprint = JSON.stringify([blocks.map(b => b.target), nodes]);
          if (initial && (nodes.length !== ids.size || initial !== fingerprint)) {
            throw new AgentError('Целевой пункт изменился. Прочитайте его ещё раз.');
          }
          initial = fingerprint;
          const actions = multi ? prepareParagraphs(editor, blocks, text) :
            [prepareChange(editor, {...blocks[0], text, insert})];
          const changeIds = [];
          let commentId;
          for (const apply of actions) {
            events.length = 0;
            apply();
            const edits = events.filter(e => e.type === 'trackedChange' && e.event === 'add');
            if (edits.length !== 1 || !edits[0].changeId) throw new AgentError('Не удалось оформить предложение одной правкой.');
            const [edit] = edits;
            const target = {kind: 'trackedChange', trackedChangeId: edit.changeId, side: edit.trackedChangeType === 'delete' ? 'deleted' : 'inserted'};
            const explanation = actions.at(-1) === apply && comment;
            const note = explanation && api.comments.create({target, text: explanation}, {changeMode: 'direct'});
            publishThread(ydoc, document.id, edit, events, note, explanation);
            changeIds.unshift(edit.changeId);
            commentId = note?.id ?? null;
          }
          if (changeIds.length > 1) ydoc.getMap('change-groups').set(changeIds[0], changeIds);
          return {blockId: blocks[0].target.start.blockId, changeId: changeIds[0], changeIds, commentId};
        } finally { editor.destroy(); }
      }, this.actor);
    } catch (error) {
      if (error instanceof AgentError) throw error;
      throw new AgentError(error.message);
    }
  }

  async #comment(doc, target, text) {
    const created = await doc.comments.create({ target, text, changeMode: 'direct' });
    if (!created?.success) throw new AgentError('Движок документов не добавил комментарий');
    return created;
  }
}

// SDK и локальный редактор возвращают совпадения порциями. Не смешиваем
// результаты разных редакций при изменениях между страницами поиска.
async function textMatches(doc, pattern, within, max = Infinity) {
  const items = [];
  let revision;
  for (;;) {
    const page = await doc.query.match({select: {type: 'text', pattern, mode: 'contains', caseSensitive: true},
      ...(within && {within}), offset: items.length, limit: Math.min(100, max - items.length)});
    if (items.length && revision !== page.evaluatedRevision) throw new AgentError('Документ изменился. Повторите поиск.');
    revision = page.evaluatedRevision;
    items.push(...page.items);
    if (items.length >= max || items.length >= page.total) return {items, total: page.total};
    if (!page.items.length) throw new AgentError('Не удалось получить все совпадения. Повторите поиск.');
  }
}

async function allItems(directory) {
  const items = [];
  for (;;) {
    const page = await directory.list({offset: items.length, limit: 100});
    items.push(...page.items);
    if (!page.items.length || items.length >= page.total) return items;
  }
}

// В файле Word удалённая и вставленная части одной замены имеют собственные
// адреса. Комментарий может указывать на любую из них, карточка в комнате одна.
function restoreThreads(room, documentId, changes, comments) {
  const rows = room.getArray('comments');
  const imported = new Map();
  if (changes.length) {
    for (const node of room.getXmlFragment('supereditor').createTreeWalker(n => n instanceof Y.XmlText)) {
      for (const {attributes} of node.toDelta()) {
        for (const type of ['trackInsert', 'trackDelete']) {
          const mark = attributes?.[type];
          if (mark?.id && mark.sourceId != null) imported.set('word:' + type + ':' + mark.sourceId, mark.id);
        }
      }
    }
  }
  const existing = new Map(rows.toArray().map(row => [row.get('commentId'), row]));
  const parents = new Map();
  const types = new Map([
    ['replacement', 'both'], ['insertion', 'insert'], ['insert', 'insert'],
    ['deletion', 'delete'], ['delete', 'delete'],
  ]);
  for (const change of changes) {
    const type = types.get(change.type);
    if (!type) continue;
    const id = imported.get(change.id) ?? change.id;
    for (const key of revisionKeys(change)) parents.set(key, id);
    if (existing.has(id)) continue;
    rows.push([new Y.Map(Object.entries({
      commentId: id, documentId, trackedChange: true, isInternal: false,
      trackedChangeType: type,
      trackedChangeText: change.insertedText ?? change.excerpt, deletedText: change.deletedText,
      creatorName: change.author, creatorEmail: change.authorEmail, createdTime: change.date,
    }))]);
  }
  for (const item of comments) {
    const row = existing.get(item.id);
    if (!row || !isDiscussion(item)) continue;
    if (item.text && !row.get('commentText')) row.set('commentText', escapeHtml(item.text));
    const parent = parents.get(item.trackedChangeLink?.trackedChangeId);
    if (!parent || item.id === parent) continue;
    row.set('trackedChangeParentId', parent);
    row.set('trackedChange', false);
  }
}

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// В браузере события редактора переносит в Yjs панель комментариев.
// В серверном редакторе нет панели, сохраняем те же записи в комнате.
function publishThread(ydoc, documentId, edit, events, note, comment) {
  const rows = [{
    commentId: edit.changeId, trackedChange: true, isInternal: false, documentId,
    trackedChangeType: edit.trackedChangeType, trackedChangeText: edit.trackedChangeText,
    deletedText: edit.deletedText, creatorName: edit.author, creatorEmail: edit.authorEmail,
    createdTime: edit.date,
  }];
  if (comment) {
    const linked = events.find(e => e.type === 'update' && e.comment?.commentId === note?.id)?.comment;
    if (!linked || linked.trackedChangeParentId !== edit.changeId) {
      throw new AgentError('Не удалось связать правку с пояснением.');
    }
    rows.push({...linked, documentId, fileId: documentId, trackedChange: false, commentText: escapeHtml(comment)});
  }
  ydoc.getArray('comments').push(rows.map(row => new Y.Map(Object.entries(row))));
}

function revisionKeys(change) {
  const keys = [change.id];
  const {insert, delete: removed} = change.wordRevisionIds ?? {};
  if (insert != null) keys.push('word:trackInsert:' + insert);
  if (removed != null) keys.push('word:trackDelete:' + removed);
  return keys;
}

function discussions(comments, changes, includeResolved = false) {
  // После импорта ссылка на удалённую часть тоже ведёт к общей замене.
  const ids = new Map();
  for (const change of changes) for (const key of revisionKeys(change)) ids.set(key, change.id);
  return comments.filter(c => isDiscussion(c) && (includeResolved || c.status !== 'resolved')).map(c => {
    const ref = c.trackedChangeLink?.trackedChangeId;
    const text = ref && ['agent@pir-doc.local', 'agent@svod.local'].includes(c.creatorEmail)
      ? c.text?.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&') : c.text;
    return { id: c.id, parentId: c.parentCommentId ?? null, author: c.creatorName, text,
      changeId: ids.get(ref) ?? ref, anchoredText: c.anchoredText, status: c.status,
      createdAt: c.createdTime ? new Date(c.createdTime).toISOString() : null };
  });
}

function suggestionView(c) {
  return { id: c.id, type: c.type, author: c.author, excerpt: c.excerpt, date: c.date };
}
