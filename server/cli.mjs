#!/usr/bin/env node
// Команды администратора: создать пользователя, показать токен агента, список пользователей.
//   node server/cli.mjs user add "Имя Фамилия" [email]   — создаёт пользователя и один раз печатает его ключ входа
//   node server/cli.mjs user list                        — пользователи (без ключей)
//   node server/cli.mjs agent-token                      — токен агента для подключения ИИ-агента (MCP)
import { loadConfig } from './config.mjs';
import { Store, AGENT_ID } from './store.mjs';

const env = { ...process.env };
// команды работают с тем же каталогом данных, что и сервер (PIR_DOC_DATA)
const config = loadConfig(env);
const store = new Store(config);
const [group, action, ...rest] = process.argv.slice(2);

if (group === 'user' && action === 'add') {
  const name = rest[0]?.trim();
  if (!name) {
    console.error('укажите имя: node server/cli.mjs user add "Имя Фамилия" [email]');
    process.exit(2);
  }
  const { user, token } = store.createUser({ name, email: rest[1] ?? '' });
  console.log(`Пользователь создан: ${user.name}${user.email ? ` <${user.email}>` : ''}`);
  console.log(`Ключ входа (показывается один раз, сохраните его): ${token}`);
} else if (group === 'user' && action === 'list') {
  for (const user of Object.values(store.users.data)) console.log(`${user.agent ? '[агент] ' : ''}${user.id}  ${user.name}${user.email ? `  <${user.email}>` : ''}`);
} else if (group === 'agent-token') {
  console.log(config.agentToken);
} else {
  console.error('команды: user add "Имя" [email] | user list | agent-token');
  process.exit(2);
}
