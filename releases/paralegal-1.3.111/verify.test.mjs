import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {relative, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const read = path => readFileSync(new URL(path, import.meta.url));
const digest = data => createHash('sha256').update(data).digest('hex');

test('Исходные файлы и результат сборки совпадают с πR Doc в Paralegal 1.3.111', () => {
  const sums = read('SHA256SUMS');
  assert.equal(digest(sums), '607599c9a8b56ad9968fd235904add6d16cadc80d91ccc750e6d75da2049e7e1');
  const dist = 'vendor/svod/web/dist/';
  const expectedFiles = [];
  for (const line of sums.toString().trimEnd().split('\n')) {
    const [expected, path] = line.split('  ');
    assert.equal(digest(read(path)), expected, path);
    if (path.startsWith(dist)) expectedFiles.push(path.slice(dist.length));
  }
  const root = fileURLToPath(new URL(dist, import.meta.url));
  const files = readdirSync(root, {recursive: true, withFileTypes: true});
  const actual = files.filter(f => f.isFile()).map(f =>
    relative(root, join(f.parentPath, f.name)).split(sep).join('/'));
  assert.deepEqual(actual.sort(), expectedFiles.sort());
});
