// Комнаты совместной работы: сервер Hocuspocus (MIT) внутри нашего процесса на том же порту,
// что и HTTP. Хранит состояние документа комнаты (Yjs) файлом; подключение — только по токену и участнику документа.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Hocuspocus } from '@hocuspocus/server';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { AGENT_ID } from './store.mjs';
import { stripBasePath } from './config.mjs';

export function createRooms({ config, store, auth, log, httpServer }) {
  // Состояние совместного редактирования остаётся на сервере. Публичный
  // журнал хранит только время изменений, пока сам документ существует.
  const journals = new WeakMap();
  function journal(document) {
    if (!journals.has(document)) journals.set(document, {epoch:randomUUID(), seq:0, revision:0, events:[]});
    return journals.get(document);
  }
  const access = new Map();
  const channels = new WeakMap();
  function disconnect(matches) {
    for (const [socket, tickets] of access) {
      if (!tickets.some(matches)) continue;
      // Останавливаем приём данных сразу. Клиенту отправляем причину
      // закрытия, не дожидаясь от него ответа на кадр Close.
      const channel = channels.get(socket);
      if (!channel || socket.destroyed) { socket.destroy(); continue; }
      channel.pause();
      channel.close(4403, 'document-access-ended');
      socket.destroySoon();
    }
  }
  auth.onRevoke = id => disconnect(ticket => ticket.profile === id);
  store.onDelete = id => disconnect(ticket => ticket.documentId === id);
  store.onRemove = (id, user) => disconnect(ticket => ticket.documentId === id &&
    [user, 'agent:' + user].includes(ticket.userId) && !store.roleIn(store.getDocument(id),ticket.userId));
  function persistRoom(id, room) {
    const file = store.roomPath(id);
    writeFileSync(`${file}.tmp`, Y.encodeStateAsUpdate(room));
    renameSync(`${file}.tmp`, file);
    store.restoreReviewLinks(id, room);
  }
  const hocuspocus = new Hocuspocus({
    quiet: true,
    debounce: 1500,
    maxDebounce: 10_000,
    async onLoadDocument({ documentName, document }) {
      const file = store.roomPath(documentName);
      if (existsSync(file)) Y.applyUpdate(document, new Uint8Array(readFileSync(file)));
      store.restoreReviewLinks(documentName, document);
      const barriers = document.getMap('save-barriers');
      const meta = document.getMap('meta');
      document.on('update', (_update, _origin, _doc, transaction) => {
        const entry = store.getDocument(documentName);
        if (!entry) return;
        const log = journal(entry);
        // Учитываем и чистые удаления, и правки других участников. Маркеры
        // доставки и время загрузки частей DOCX редакцию не меняют.
        for (const [type, keys] of transaction.changed) {
          if (type === barriers || (type === meta && keys.size === 1 && keys.has('partsLastHydratedAt'))) continue;
          log.revision++;
          if (entry.currentVersion) {
            delete entry.currentVersion;
            store.touch(entry);
          }
          break;
        }
        log.events.push({kind:'update', sequence:++log.seq, at:new Date().toISOString()});
        if (log.events.length > 100) log.events.shift();
      });
    },
    async onStoreDocument({ documentName, document }) {
      // Последнее отключение может прийти уже после удаления документа.
      if (!store.getDocument(documentName)) return;
      persistRoom(documentName, document);
    },
    async onAuthenticate({ documentName, token, connection, request }) {
      const ticket = auth.verifyCollabToken(token, documentName);
      const document = ticket && store.getDocument(documentName);
      const role = ticket && document ? store.roleIn(document, ticket.userId) : null;
      // агент входит в ещё не созданную комнату, чтобы создать её из исходного DOCX;
      // в созданную — только если владелец документа его допустил
      const seeding = ticket?.userId === AGENT_ID && document && !document.seeded;
      if (!role && !seeding) throw new Error('доступ к документу не разрешён');
      const socket = request.socket;
      if (!access.has(socket)) {
        access.set(socket, []);
        socket.once('close', () => access.delete(socket));
      }
      access.get(socket).push(ticket);
      if (role === 'viewer') connection.readOnly = true;
    },
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  // клиент Hocuspocus подключается к адресу комнаты как есть (имя документа идёт в сообщениях, не в пути)
  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://x');
    const path = stripBasePath(pathname, config.basePath);
    if (path !== config.collabPath && !path.startsWith(`${config.collabPath}/`)) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      channels.set(socket, ws);
      hocuspocus.handleConnection(ws, req);
    });
  });

  return {
    // Если во время экспорта поступила правка, файл остаётся в истории,
    // но текущей редакцией его считать уже нельзя.
    versionCheckpoint(document) {
      const log = journal(document);
      const revision = log.revision;
      return () => {
        if (revision !== log.revision) return false;
        const room = hocuspocus.documents.get(document.id);
        if (room) persistRoom(document.id, room);
        return true;
      };
    },
    changes(document, since) {
      const {epoch, seq, events} = journal(document);
      const cursor = epoch + '.' + seq;
      if (since === null) return {cursor, changes:[], reset:false};
      const sequence = Number(since.split('.')[1]);
      const reset = !since.startsWith(epoch + '.') || !Number.isSafeInteger(sequence) ||
        sequence > seq || sequence < seq - events.length;
      return {cursor, changes:reset ? [] : events.filter(event => event.sequence > sequence), reset};
    },
    async waitForEntry(id, name, key) {
      const room = hocuspocus.documents.get(id);
      if (!room) return false;
      const barriers = room.getMap(name);
      if (barriers.has(key)) return true;
      return new Promise(resolve => {
        const check = () => {
          if (barriers.has(key)) finish(true);
        };
        function finish(ok) {
          barriers.unobserve(check);
          clearTimeout(timer);
          resolve(ok);
        }
        const timer = setTimeout(() => finish(false), 5000);
        barriers.observe(check);
      });
    },
    // Во время импорта документ уже открыт движком, но ещё не опубликован.
    initializeThreads(document, hydrate) {
      const live = hocuspocus.documents.get(document.id);
      if (!live || document.seeded) throw new Error('Комната для импорта не открыта.');
      live.transact(() => hydrate(live));
    },
    // Вносим проверенную правку и пояснение в комнату одним обновлением.
    // Пока движок открывает копию, другой участник мог изменить оригинал.
    async changeAsAgent(id, prepare, actor) {
      // При загрузке через агента агент сам владеет документом.
      const allowed = () => (!actor?.profile || auth.profiles.has(actor.profile)) &&
        store.hasRole(store.roleIn(store.getDocument(id), actor?.id ?? AGENT_ID), 'suggester');
      if (!allowed()) throw new Error('Агент не допущен к документу.');
      const connection = await hocuspocus.openDirectConnection(id);
      const live = connection.document;
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const draft = new Y.Doc();
          let changed = false;
          const onUpdate = () => { changed = true; };
          try {
            live.on('update', onUpdate);
            const base = Y.encodeStateVector(live);
            Y.applyUpdate(draft, Y.encodeStateAsUpdate(live));
            if (!draft.getXmlFragment('supereditor').length) throw new Error('Комната документа ещё не готова.');
            const result = await prepare(draft);
            if (changed) continue;
            const delta = Y.encodeStateAsUpdate(draft, base);
            let applied = false;
            await connection.transact(room => {
              if (!allowed()) throw new Error('Доступ агента отозван.');
              if (changed) return;
              Y.applyUpdate(room, delta);
              applied = true;
            });
            if (applied) return result;
          } finally {
            live.off('update', onUpdate);
            draft.destroy();
          }
        }
        throw new Error('Документ изменился. Прочитайте его ещё раз.');
      } finally {
        await connection.disconnect();
      }
    },
    async close() {
      await hocuspocus.destroy().catch(() => {});
      sockets.close();
    },
  };
}
