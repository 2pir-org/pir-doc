#!/usr/bin/env node
// πR Doc — точка входа сервера: HTTP (страницы, API), комнаты совместной работы и MCP на одном порту.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { loadConfig, stripBasePath } from './config.mjs';
import { Store } from './store.mjs';
import { Auth } from './auth.mjs';
import { AgentBridge, cleanupSessionCopies } from './agent.mjs';
import { createRooms } from './rooms.mjs';
import { createHttpHandler, send } from './http.mjs';
import { createMcp } from './mcp.mjs';

export function createApp({ env = process.env, log = console.log } = {}) {
  const config = loadConfig(env);
  const store = new Store(config);
  store.ensureAgent(config.agentName);
  const auth = new Auth(config, store);
  const httpServer = createServer(async (req, res) => {
    try {
      const path = stripBasePath(new URL(req.url ?? '/', 'http://x').pathname, config.basePath);
      if (path === '/mcp' || path.startsWith('/mcp/')) return await ctx.mcp.handle(req, res);
      if (!(await handleHttp(req, res))) send(res, 404, { error: 'не найдено' });
    } catch (error) {
      log(`HTTP ${req.method} ${req.url}: ${error.message}`);
      if (!res.headersSent) send(res, 500, { error: 'внутренняя ошибка' });
      else res.end();
    }
  });
  const rooms = createRooms({ config, store, auth, log, httpServer });
  const ctx = { config, store, auth, log, rooms };
  ctx.agent = new AgentBridge(ctx);
  const handleHttp = createHttpHandler(ctx);
  ctx.mcp = createMcp(ctx);

  return {
    config,
    store,
    auth,
    agent: ctx.agent,
    mcp: ctx.mcp,
    rooms,
    httpServer,
    async listen() {
      await new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(config.port, config.host, resolve);
      });
      // фактический порт: при PIR_DOC_PORT=0 его выбирает система
      const port = httpServer.address()?.port ?? config.port;
      // движок документов и комнаты соединяются по этому порту
      config.port = port;
      cleanupSessionCopies(config.dataDir, log);
      return port;
    },
    async close() {
      httpServer.closeIdleConnections?.();
      await ctx.mcp.close();
      await ctx.agent.dispose();
      await rooms.close();
      // сервер не закроется, пока открыты длинные соединения (SSE-поток MCP, keep-alive): дожидаться их не нужно
      const closed = new Promise((resolve) => httpServer.close(() => resolve()));
      httpServer.closeAllConnections?.();
      await closed;
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const port = await app.listen();
  console.log(`πR Doc запущен: порт ${port}, данные в ${app.config.dataDir}; интерфейс — http://localhost:${port}/`);
  // строка готовности: портал читает её и знает адрес программы
  const marker = process.env.PIR_DOC_DATA == null && process.env.SVOD_DATA != null ? 'SVOD_READY ' : 'PIR_DOC_READY ';
  console.log(marker + JSON.stringify({
    host: app.config.host,
    port,
    basePath: app.config.basePath,
    dataDir: app.config.dataDir,
  }));
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n[${signal}] остановка…`);
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}
