import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
const sha256 = value => createHash('sha256').update(value).digest('hex');
for (const [version, digest] of [
  ['1.3.111', '607599c9a8b56ad9968fd235904add6d16cadc80d91ccc750e6d75da2049e7e1'],
  ['1.3.112', 'a59161fb27b5ba265c07505f633216e4588e977ce64bb915b2444c367ea42a73'],
]) {
  test('Paralegal ' + version + ' · контрольные суммы исходников πR Doc', () => {
    const dir = 'releases/paralegal-' + version + '/';
    const sums = read(dir + 'SHA256SUMS');
    assert.equal(sha256(sums), digest);
    for (const line of sums.trimEnd().split('\n')) {
      const [expected, path] = line.split('  ');
      if (!path.startsWith('vendor/svod/web/dist/')) assert.equal(sha256(read(dir + path)), expected, path);
    }
    assert.ok(read('README.md').includes(dir));
  });
}

const original = fileURLToPath(new URL('../../releases/paralegal-1.3.112', import.meta.url));
function snapshot(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'pir-doc-source-'));
  t.after(() => rmSync(tmp, {recursive:true, force:true}));
  const source = join(tmp, 'source'), out = join(tmp, 'release');
  cpSync(original, source, {recursive:true, filter: name => !/[\\/](node_modules|dist|data)$/.test(name)});
  function change(name, transform) {
    const path = join(source, name);
    writeFileSync(path, transform(readFileSync(path, 'utf8')));
  }
  function refresh() {
    const path = join(source, 'SHA256SUMS');
    const before = sha256(readFileSync(path));
    change('SHA256SUMS', text => text.replace(/^[a-f0-9]{64}  (?!vendor\/svod\/web\/dist\/)(.+)$/gm,
      (_, name) => sha256(readFileSync(join(source,name))) + '  ' + name));
    change('verify.test.mjs', text => text.replace(before, sha256(readFileSync(path))));
  }
  function invoke(...args) {
    const tool = fileURLToPath(new URL('../../scripts/embedded-release.py', import.meta.url));
    const result = spawnSync('python3', ['-IB', tool, source, ...args], {encoding:'utf8'});
    if (result.status !== 0) throw new Error(result.stderr || String(result.error));
    return JSON.parse(result.stdout);
  }
  const prior = join(tmp, 'pir-doc.json');
  const {action, ...meta} = invoke('--audit');
  assert.equal(action, 'audit');
  writeFileSync(prior, JSON.stringify(meta));
  const run = (...args) => invoke('--previous', original, '--previous-json', prior, ...args);
  return {source, out, change, refresh, run, invoke};
}

test('πR Doc · воспроизводится архив 0.1.0, смена номера приложения и пересборка его не меняют', t => {
  const {source, out, change, refresh, run, invoke} = snapshot(t);
  assert.throws(() => invoke('--out', out), /--previous-json/);
  const audit = join(source, 'audit');
  const historical = invoke('--audit', '--out', audit);
  assert.equal(historical.sha256, '5c639fe467b89eae98c82134b8fc4245d06219a6f73e4beb6584de304dbbfe8c');
  assert.equal(sha256(readFileSync(join(audit, 'pir-doc-paralegal-1.3.112.tar.gz'))), historical.sha256);
  for (const name of ['package.json','package-lock.json','README.md','vendor/svod/NOTICE.md',
                      'vendor/svod/web/doc.html','vendor/svod/web/index.html']) {
    change(name, text => text.replaceAll('1.3.112','1.4.0'));
  }
  change('vendor/svod/package.json', text => text.replace('0.1.0','0.1.1'));
  refresh();
  const plan = run('--out', out);
  assert.equal(plan.action, 'reuse');
  assert.equal(plan.version, '0.1.0');
  assert.equal(plan.sha256, historical.sha256);
  assert.equal(existsSync(out), false);
});

test('πR Doc · изменённые исходники требуют нового номера, архив и опись воспроизводимы', t => {
  const {source, out, change, refresh, run} = snapshot(t);
  change('vendor/svod/server/http.mjs', text => text + '\n// Изменение редактора\n');
  assert.throws(() => run(), /SHA256SUMS/);
  refresh();
  assert.throws(() => run('--out', out), /верси/i);
  assert.equal(existsSync(out), false);
  change('vendor/svod/package.json', text => text.replace('0.1.0','0.1.1'));
  refresh();
  const plan = run();
  assert.equal(plan.action, 'prepare');
  assert.equal(existsSync(out), false);
  writeFileSync(join(source, '.env'), 'TEST=excluded');
  assert.deepEqual(run('--out', out), plan);
  assert.deepEqual(readdirSync(out).sort(), ['pir-doc-0.1.1.tar.gz','pir-doc.json']);
  const receipt = join(out,'pir-doc.json');
  const meta = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.deepEqual(meta, {version:'0.1.1', sha256:sha256(readFileSync(join(out,'pir-doc-0.1.1.tar.gz'))),
    url:'https://github.com/2pir-org/pir-doc/releases/download/embedded-v0.1.1/pir-doc-0.1.1.tar.gz'});
  const repeat = join(source,'repeat');
  assert.equal(run('--previous',source,'--previous-json',receipt,'--out',repeat).action, 'reuse');
  assert.equal(existsSync(repeat), false);
  writeFileSync(receipt, JSON.stringify({...meta, sha256:'0'.repeat(64)}));
  assert.throws(() => run('--previous',source,'--previous-json',receipt), /pir-doc\.json/);
});

test('πR Doc · опись не позволяет подложить посторонний файл или ссылку', t => {
  const {source, change, run} = snapshot(t);
  const sums = readFileSync(join(source,'SHA256SUMS'));
  for (const path of ['.env', '../secret', 'vendor/svod/web/../../../.env', 'vendor/svod/server/private.pem']) {
    change('SHA256SUMS', () => sums + '0'.repeat(64) + '  ' + path + '\n');
    assert.throws(() => run(), /путь/i);
  }
  writeFileSync(join(source,'SHA256SUMS'), sums);
  const file = 'vendor/svod/server/http.mjs';
  rmSync(join(source,file));
  symlinkSync(join(original,file),join(source,file));
  assert.throws(() => run(), /ссылк/i);
});

test('release · автономная сборка πR Doc, локальный запуск и лицензия', () => {
  assert.match(read('README.md'), /^# πR Doc\n/);
  assert.equal(JSON.parse(read('package.json')).license, 'AGPL-3.0-only');
  assert.match(read('docker-compose.yml'), /127\.0\.0\.1:8080:8080/);
  for (const script of ['scripts/smoke.sh', 'scripts/docker-check.sh']) {
    assert.doesNotMatch(read(script), /\/Users\//);
  }
  for (const file of ['.dockerignore', '.gitignore']) assert.match(read(file), /^\.env$/m);
});

test('release · владелец видит ключ один раз и входит в ту же учётную запись', async t => {
  const {createApp} = await import('../../server/index.mjs');
  const {mkdtempSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'pir-doc-login-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = 'http://127.0.0.1:' + port;
  const app = await createApp({env:{PIR_DOC_DATA:dir, PIR_DOC_PORT:String(port), PIR_DOC_HOST:'127.0.0.1'}, log:()=>{}});
  t.after(async () => {await app.close(); rmSync(dir, {recursive:true,force:true});});
  await app.listen();
  const post = (url, data) => fetch(base + url, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(data)});
  const first = await post('/api/users',{name:'Владелец'});
  const data = await first.json();
  assert.ok(typeof data.loginKey === 'string' && data.loginKey.length >= 24);
  assert.match(first.headers.get('cache-control'), /no-store/);
  const again = await post('/api/session',{token:data.loginKey});
  assert.equal(again.status, 200);
  const result = await again.json();
  assert.equal(result.user.id, data.user.id);
  assert.ok(!JSON.stringify(result).includes(data.loginKey));
});

test('снимок πR Doc 0.1.1 воспроизводится без прежнего пути и номера приложения', t => {
  const snapshot = fileURLToPath(new URL('../../releases/embedded-v0.1.1/', import.meta.url));
  const tool = fileURLToPath(new URL('../../scripts/embedded-release.py', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'pir-doc-embedded-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const pin = join(dir, 'pir-doc.json');
  writeFileSync(pin, JSON.stringify({
    version: '0.1.1', sha256: 'aaacab0bf31eb2364836b4c5df1dc758f65aacae30a909bdaec5e5d2d3db89ab',
    url: 'https://github.com/2pir-org/pir-doc/releases/download/embedded-v0.1.1/pir-doc-0.1.1.tar.gz',
  }));
  const r = spawnSync('python3', ['-IB', tool, snapshot, '--audit', '--previous-json', pin], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).action, 'audit');
  assert.match(readFileSync(join(snapshot, 'SHA256SUMS'), 'utf8'), /vendor\/pir-doc\/server\/index.mjs/);
  assert.ok(!existsSync(join(snapshot, 'vendor/svod')));
});
