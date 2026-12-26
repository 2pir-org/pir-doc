// MCP-сервер (Streamable HTTP, /mcp): инструменты агента поверх моста к движку документов.
// Агент входит токеном агента (Authorization: Bearer) и работает только с документами, куда его допустили.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { AGENT_ID } from './store.mjs';

const { version } = createRequire(import.meta.url)('../package.json');

class ToolError extends Error {}

const documentId = z.string().min(1).describe('id документа — из list_documents');
const text = (name) => z.string().min(1).describe(name);
const address = {
  blockId: z.string().min(1).max(240).optional().describe('Абзац из find_text, обязателен при выборе позиции'),
  start: z.number().int().nonnegative().optional().describe('Позиция в этом абзаце из find_text'),
};
const ok = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 1) }] });
const fail = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

export function buildMcpServer(ctx) {
  const server = new McpServer({ name: 'pir-doc', version });
  const access = (id) => {
    const document = ctx.store.getDocument(id);
    if (!document || !ctx.store.roleIn(document, AGENT_ID)) throw new ToolError(`Агент не допущен к документу ${id}: владелец документа должен добавить агента (в интерфейсе документа — «Добавить агента»).`);
    return document;
  };
  // ошибка инструмента — ответом агенту, а не сбоем транспорта
  const run = async (id, operation) => {
    try {
      return ok(await ctx.agent.run(id, () => operation(access(id))));
    } catch (error) {
      if (error instanceof ToolError || error.code) return fail(error.message);
      throw error;
    }
  };

  server.registerTool('list_documents', { title: 'Документы, к которым агент допущен', inputSchema: {} }, async () =>
    ok(ctx.store.listDocuments(AGENT_ID).map((d) => ({ id: d.id, title: d.title, updatedAt: d.updatedAt }))));

  server.registerTool('read_document', {
    title: 'Прочитать документ',
    description: 'Возвращает текст документа в текущем виде, незакрытые предложения (правки) и ветки комментариев. Читать заново перед каждой записью: документ меняют люди.',
    inputSchema: { document_id: documentId },
  }, async (a) => run(a.document_id, (d) => ctx.agent.read(d)));

  server.registerTool('find_text', {
    title: 'Найти текст',
    description: 'Проверяет, что фрагмент есть в документе, и показывает контекст. При нескольких совпадениях передайте blockId и start нужной строки.',
    inputSchema: { document_id: documentId, text: text('Искомый отрывок (точно как в документе)') },
  }, async (a) => run(a.document_id, (d) => ctx.agent.find(d, a.text)));

  server.registerTool('suggest_replacement', {
    title: 'Предложить замену',
    description: 'Заменяет фрагмент как отслеживаемое изменение (предложение): человек принимает или отклоняет его в редакторе. Не переписывает текст молча.',
    inputSchema: { document_id: documentId, ...address, find: text('Точный отрывок или смежные абзацы через перенос строки, по одному новому на каждый исходный'), replace: z.string().describe('Предлагаемый текст; пустая строка — удалить фрагмент'), comment: z.string().max(2000).optional().describe('Пояснение предложения: станет комментарием у правки') },
  }, async (a) => run(a.document_id, (d) => ctx.agent.suggestReplace(d, a)));

  server.registerTool('suggest_insertion', {
    title: 'Предложить вставку',
    description: 'Вставляет текст сразу после указанного отрывка как отслеживаемое изменение.',
    inputSchema: { document_id: documentId, ...address, after: text('Отрывок, после которого вставить (точный)'), text: text('Вставляемый текст'), comment: z.string().max(2000).optional().describe('Пояснение: станет комментарием у вставки') },
  }, async (a) => run(a.document_id, (d) => ctx.agent.suggestInsert(d, a)));

  server.registerTool('add_comment', {
    title: 'Прокомментировать фрагмент',
    description: 'Оставляет комментарий к фрагменту документа (новая ветка).',
    inputSchema: { document_id: documentId, ...address, find: text('Фрагмент, к которому комментарий'), text: text('Текст комментария') },
  }, async (a) => run(a.document_id, (d) => ctx.agent.addComment(d, a)));

  server.registerTool('reply_to_comment', {
    title: 'Ответить в ветке комментария',
    description: 'Отвечает в существующей ветке — например, на вопрос юриста.',
    inputSchema: { document_id: documentId, comment_id: text('id корневого комментария ветки (из read_document)'), text: text('Текст ответа') },
  }, async (a) => run(a.document_id, (d) => ctx.agent.reply(d, { commentId: a.comment_id, text: a.text })));

  server.registerTool('resolve_comment', {
    title: 'Закрыть ветку комментария',
    inputSchema: { document_id: documentId, comment_id: text('id комментария') },
  }, async (a) => run(a.document_id, (d) => ctx.agent.resolve(d, { commentId: a.comment_id })));

  server.registerTool('list_suggestions', {
    title: 'Незакрытые предложения в документе',
    description: 'Правки всех участников, которые ещё не приняты и не отклонены: автор, тип и вид правки.',
    inputSchema: { document_id: documentId },
  }, async (a) => run(a.document_id, (d) => ctx.agent.listSuggestions(d)));

  server.registerTool('save_version', {
    title: 'Сохранить версию документа',
    description: 'Фиксирует текущее состояние комнаты как DOCX-версию (с правками и комментариями).',
    inputSchema: { document_id: documentId, label: z.string().max(200).optional().describe('Название версии') },
  }, async (a) => {
    const entry = await run(a.document_id, async (d) => {
      const snapshot = await ctx.agent.snapshot(d.id, ctx.config.dataDir);
      return ctx.store.addVersion(d, { label: a.label, by: AGENT_ID, path: snapshot });
    });
    return entry;
  });

  return server;
}

export function createMcp(ctx) {
  const sessions = new Map();

  const authenticate = (req) => {
    const bearer = /^Bearer\s+(.+)$/.exec(req.headers.authorization ?? '');
    return bearer && ctx.store.userByToken(bearer[1])?.id === AGENT_ID;
  };

  return {
    async handle(req, res) {
      if (!authenticate(req)) {
        res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' });
        res.end(JSON.stringify({ error: 'нужен токен агента (Authorization: Bearer)' }));
        return;
      }
      const requestId = req.headers['mcp-session-id'];
      try {
        let entry = requestId ? sessions.get(requestId) : undefined;
        if (requestId && !entry) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'сессия MCP не найдена' }));
          return;
        }
        if (!entry) {
          const server = buildMcpServer(ctx);
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id) => sessions.set(id, entry),
          });
          entry = { server, transport };
          transport.onclose = () => sessions.delete(transport.sessionId);
          await server.connect(transport);
        }
        await entry.transport.handleRequest(req, res);
      } catch (error) {
        ctx.log(`MCP: ${error.message}`);
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'внутренняя ошибка MCP' }));
        }
      }
    },
    async close() {
      for (const { server, transport } of sessions.values()) {
        await transport.close().catch(() => {});
        await server.close().catch(() => {});
      }
      sessions.clear();
    },
  };
}
