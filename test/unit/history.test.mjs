import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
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
    const tool = fileURLToPath(new URL('../../scripts/release.py', import.meta.url));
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
  assert.throws(() => run('--out', out), /только из корня/);
  assert.equal(existsSync(out), false);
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

test('из основной программы получается один воспроизводимый выпуск для всех способов запуска', t => {
  const temp = mkdtempSync(join(tmpdir(), 'pir-doc-export-'));
  t.after(() => rmSync(temp, {recursive:true, force:true}));
  const base = fileURLToPath(new URL('../..', import.meta.url));
  const project = join(temp, 'program');
  cpSync(base, project, {recursive:true, filter: path => !/[\\/](node_modules|dist|data|releases|\.git|SHA256SUMS)$/.test(path)});
  const tool = join(project, 'scripts/release.py');
  const run = (...args) => {
    const result = spawnSync('python3', ['-IB', tool, project, ...args], {encoding:'utf8'});
    if (result.status !== 0) throw new Error(result.stderr || String(result.error));
    return JSON.parse(result.stdout);
  };
  const dist = join(project, 'web/dist');
  mkdirSync(dist, {recursive:true});
  for (const page of ['index.html','doc.html']) cpSync(join(project, 'web', page), join(dist, page));
  writeFileSync(join(project, '.env'), 'private-test-config');
  const {action, ...meta} = run('--build');
  const pin = join(temp,'pin.json'), output = join(temp,'result'), saved = join(temp,'saved');
  writeFileSync(pin, JSON.stringify(meta));
  assert.equal(action, 'build');
  assert.equal(meta.url, 'https://github.com/2pir-org/pir-doc/releases/download/v' + meta.version + '/pir-doc-' + meta.version + '.tar.gz');
  assert.equal(run('--audit','--previous-json',pin,'--out',output).action, 'audit');
  const shipped = join(output, 'pir-doc');
  assert.ok(!existsSync(join(shipped, '.env')));
  for (const file of ['server/index.mjs','web/dist/doc.html','web/dist/pir-doc-source.tar.gz','package.json','package-lock.json','LICENSE']) {
    assert.deepEqual(readFileSync(join(shipped,file)),readFileSync(join(project,file)));
  }
  cpSync(project,saved,{recursive:true});
  const compare = () => run('--previous',saved,'--previous-json',pin);
  assert.equal(compare().action, 'reuse');
  writeFileSync(join(project,'server/http.mjs'), '// изменение сервера');
  assert.throws(compare,/верси/i);
  for (const name of ['package.json','package-lock.json']) {
    const path = join(project,name);
    const pkg = JSON.parse(readFileSync(path));
    pkg.version = '999.0.0';
    if (pkg.packages) pkg.packages[''].version = pkg.version;
    writeFileSync(path, JSON.stringify(pkg));
  }
  run('--build');
  assert.equal(compare().action,'prepare');
  writeFileSync(join(project,'server/private.mjs'), '// не входит в выпуск');
  assert.throws(() => run('--build'),/список файлов/);
});
