// Комнаты совместной работы: сервер Hocuspocus (MIT) внутри нашего процесса на том же порту,
// что и HTTP. Хранит состояние документа комнаты (Yjs) файлом; подключение — только по токену и участнику документа.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Hocuspocus } from '@hocuspocus/server';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { AGENT_ID } from './store.mjs';
import { stripBasePath } from './config.mjs';

export function createRooms({ config, store, auth, log, httpServer }) {
  const hocuspocus = new Hocuspocus({
    quiet: true,
    debounce: 1500,
    maxDebounce: 10_000,
    async onLoadDocument({ documentName, document }) {
      const file = store.roomPath(documentName);
      if (existsSync(file)) Y.applyUpdate(document, new Uint8Array(readFileSync(file)));
    },
    async onStoreDocument({ documentName, document }) {
      const file = store.roomPath(documentName);
      const update = Y.encodeStateAsUpdate(document);
      writeFileSync(`${file}.tmp`, update);
      renameSync(`${file}.tmp`, file);
    },
    async onAuthenticate({ documentName, token, connection }) {
      const ticket = auth.verifyCollabToken(token, documentName);
      const document = ticket && store.getDocument(documentName);
      const role = ticket && document ? store.roleIn(document, ticket.userId) : null;
      // агент входит в ещё не созданную комнату, чтобы создать её из исходного DOCX;
      // в созданную — только если владелец документа его допустил
      const seeding = ticket?.userId === AGENT_ID && document && !document.seeded;
      if (!role && !seeding) throw new Error('доступ к документу не разрешён');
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
    sockets.handleUpgrade(req, socket, head, (ws) => hocuspocus.handleConnection(ws, req));
  });

  return {
    async close() {
      await hocuspocus.destroy().catch(() => {});
      sockets.close();
    },
  };
}
