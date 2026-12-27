#!/usr/bin/env node
// Команды администратора: создать пользователя, показать токен агента, список пользователей.
//   node server/cli.mjs user add "Имя Фамилия" [email]   — создаёт пользователя и один раз печатает его ключ входа
//   node server/cli.mjs user list                        — пользователи (без ключей)
//   node server/cli.mjs agent-token                      — токен агента для подключения ИИ-агента (MCP)
import { loadConfig } from './config.mjs';
import { Store, AGENT_ID, sha256 } from './store.mjs';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const env = { ...process.env };
// команды работают с тем же каталогом данных, что и сервер (PIR_DOC_DATA)
const config = loadConfig(env);
const store = new Store(config);
const [group, action, ...rest] = process.argv.slice(2);

// Перенос остановленного личного хранилища. Разрешена только указанная
// оператором идентичность. Старые ключи и приглашения не импортируем.
function importProfile(source, subject) {
  if (!source || !subject) throw new Error('Укажите каталог данных и внешний идентификатор владельца.');
  const root = realpathSync(source);
  if (root === realpathSync(config.dataDir)) throw new Error('Нужны разные хранилища.');
  const read = rel => {
    const file = resolve(root, rel);
    if (!file.startsWith(root + '/') || realpathSync(file) !== file) throw new Error('Недопустимый путь профиля.');
    return readFileSync(file);
  };
  const users = JSON.parse(read('users.json'));
  const owners = Object.values(users).filter(user => !user.agent);
  const old = owners[0];
  if (owners.length !== 1 || old.externalId !== subject || old.id === AGENT_ID || users[old.id]?.externalId !== subject)
    throw new Error('Проверьте владельца. Поддерживается только один личный профиль.');
  const documents = JSON.parse(read('documents.json'));
  const owner = store.userByExternalId(subject) ?? store.upsertExternalUser({externalId:subject,name:old.name,email:old.email});
  const agent = store.profileAgent(owner);
  function member(id) {
    if (id === old.id) return owner.id;
    if (id === AGENT_ID) return agent.id;
    throw new Error('В личном документе есть посторонние участники.');
  }
  let count = 0;
  for (const [id, doc] of Object.entries(documents)) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) || doc.id !== id ||
        doc.members[doc.createdBy] !== 'owner' || !doc.seeded) throw new Error('Повреждён или не завершён импорт документа.');
    doc.createdBy = member(doc.createdBy);
    doc.members = Object.fromEntries(Object.entries(doc.members).map(([who,role]) => {
      if (!store.hasRole(role,'viewer')) throw new Error('Неизвестная роль.');
      return [member(who),role];
    }));
    for (const row of [...doc.versions,...(doc.reviewLinks || [])]) row.createdBy = member(row.createdBy);
    delete doc.reviewClaims;
    const existing = store.getDocument(id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(doc)) throw new Error('Конфликт версий документа ' + id);
    const copy = (rel, destination, expected) => {
      const bytes = read(rel);
      const digest = sha256(bytes);
      if (expected && (expected.bytes !== bytes.length || expected.sha256 !== digest))
        throw new Error('Содержимое не совпадает с описью ' + rel);
      mkdirSync(dirname(destination),{recursive:true,mode:0o700});
      if (!existsSync(destination)) writeFileSync(destination,bytes,{flag:'wx',mode:0o600});
      if (realpathSync(destination) !== destination || sha256(readFileSync(destination)) !== digest)
        throw new Error('Не совпадает копия ' + rel);
    };
    copy('files/' + id + '/source.docx',store.sourcePath(id),doc.source);
    for (const v of doc.versions) {
      if (!Number.isSafeInteger(v.n) || v.n < 1) throw new Error('Неверный номер версии.');
      copy('files/' + id + '/v-' + String(v.n).padStart(4,'0') + '.docx',store.versionPath(id,v.n),v);
    }
    copy('rooms/' + id + '.bin',store.roomPath(id));
    store.documents.data[id] = doc;
    count++;
  }
  store.documents.save();
  console.log('Документов перенесено и проверено',count);
}

if (group === 'profile' && action === 'import') {
  importProfile(...rest);
} else if (group === 'user' && action === 'add') {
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
  console.error('команды: profile import <путь> <внешний ID> | user add "Имя" [email] | user list | agent-token');
  process.exit(2);
}
