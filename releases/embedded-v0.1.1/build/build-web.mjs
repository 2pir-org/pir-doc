// Сборка страниц «Свода», входящих в пакет плагина.
//
// Страницы программы собираются один раз и кладутся в vendor/pir-doc/web/dist:
// плагин раздаёт их через порт DSH, и собирать их в профиле незачем.

import {fileURLToPath} from 'node:url';

import {build} from 'vite';

const root = fileURLToPath(new URL('../vendor/pir-doc', import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const previous = process.cwd();
  process.chdir(root);
  try {
    await build({configFile: fileURLToPath(new URL('./vite.config.mjs', import.meta.url))});
    console.log('paralegal-pir-doc: страницы «Свода» собраны в vendor/pir-doc/web/dist');
  } finally {
    process.chdir(previous);
  }
}
