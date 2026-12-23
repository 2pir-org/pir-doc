import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
for (const [version, digest] of [
  ['1.3.111', '607599c9a8b56ad9968fd235904add6d16cadc80d91ccc750e6d75da2049e7e1'],
  ['1.3.112', 'a59161fb27b5ba265c07505f633216e4588e977ce64bb915b2444c367ea42a73'],
]) {
  test('Paralegal ' + version + ' · контрольные суммы исходников πR Doc', () => {
    const dir = 'releases/paralegal-' + version + '/';
    const sha256 = value => createHash('sha256').update(value).digest('hex');
    const sums = read(dir + 'SHA256SUMS');
    assert.equal(sha256(sums), digest);
    for (const line of sums.trimEnd().split('\n')) {
      const [expected, path] = line.split('  ');
      if (!path.startsWith('vendor/svod/web/dist/')) assert.equal(sha256(read(dir + path)), expected, path);
    }
    assert.ok(read('README.md').includes(dir));
  });
}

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
  const app = await createApp({env:{SVOD_DATA:dir, SVOD_PORT:String(port), SVOD_HOST:'127.0.0.1'}, log:()=>{}});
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
