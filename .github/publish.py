"""Выпуск πR Doc. Без --publish только сверяем публичную поставку."""

import argparse
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import time
from urllib.error import URLError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from release import archive as release_archive, digest, inputs, number, OUTPUT

REPO = '2pir-org/pir-doc'
MAIN = 'refs/heads/main'
TAGS = 'refs/tags/'
BRANCH = 'refs/heads/release/'
ORIGIN = 'https://github.com/' + REPO


def require(condition, message):
    if not condition:
        raise ValueError(message)


class Git:
    def __init__(self, root):
        self.root = root

    def run(self, *args):
        return subprocess.check_output(['git', '-C', self.root, *args], timeout=120).decode().strip()

    def refs(self):
        raw = self.run('ls-remote', '--symref', 'origin', 'HEAD', MAIN, BRANCH+'v*', TAGS+'v*')
        refs = {ref: sha for sha, ref in (line.split('\t') for line in raw.splitlines())}
        require(refs.get('HEAD') == refs[MAIN] and raw.startswith('ref: '+MAIN+'\tHEAD\n'),
                'Ветка по умолчанию должна быть main')
        return refs

    def ancestor(self, old, new):
        return self.run('merge-base', old, new) == old

    def files(self, sha):
        data = subprocess.check_output(['git', '-C', self.root, 'archive', '--format=tar', sha],
                                       timeout=60)
        with tarfile.open(fileobj=io.BytesIO(data)) as tar:
            result = {}
            for entry in tar:
                if entry.isdir() or entry.name.startswith(('.github/', 'releases/')):
                    continue
                if entry.name == 'test/unit/history.test.mjs':
                    continue  # Тест старых выпусков требует каталог releases.
                require(entry.isfile(), 'Вместо файла ссылка: '+entry.name)
                result[entry.name] = tar.extractfile(entry).read()
            return result

    def push(self, sha, tag, existing):
        # Сохраняем объект проверенного аннотированного тега, включая его подпись.
        self.run('push', '--atomic', '--no-follow-tags', 'origin', sha+':'+MAIN,
                 (existing or sha)+':'+TAGS+tag)


class GitHub:
    def __init__(self, token=None):
        self.token = token

    def request(self, method, path, data=None):
        binary = isinstance(data, bytes)
        host = 'uploads.github.com' if binary else 'api.github.com'
        url = f'https://{host}/repos/{REPO}'+path
        headers = {'Accept': 'application/vnd.github+json'}
        if binary:
            headers['Content-Type'] = 'application/gzip'
        elif data is not None:
            data = json.dumps(data).encode()
            headers['Content-Type'] = 'application/json'
        req = Request(url, method=method, headers=headers, data=data)
        if self.token:
            req.add_unredirected_header('Authorization', 'Bearer '+self.token)
        with urlopen(req, timeout=60) as response:
            return json.loads(response.read() or b'null')

    def find(self, tag):
        # Поиск по тегу не видит черновики. Ищем их в списке с правом записи.
        items = []
        page = 1
        while True:
            batch = self.request('GET', f'/releases?per_page=100&page={page}')
            items.extend(r for r in batch if r['tag_name'] == tag)
            if len(batch) < 100:
                break
            page += 1
        require(len(items) <= 1, 'Найдено несколько выпусков с одним тегом')
        return items[0] if items else None

    def download(self, tag, name):
        # Публичная ссылка должна работать и без токена.
        with urlopen(f'{ORIGIN}/releases/download/{tag}/{name}', timeout=60) as response:
            return response.read()


def version_of(files):
    version = json.loads(files['package.json'])['version']
    number(version)
    return version


def tag_commit(refs, tag):
    return refs.get(TAGS+tag+'^{}', refs.get(TAGS+tag))


def check_archive(files, payload):
    """Сравниваем с Git каждый исходник и опись, не распаковывая вложения на диск."""
    version = version_of(files)
    prefix = 'pir-doc-'+version+'/'
    with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as tar:
        seen = set()
        for entry in tar:
            name = entry.name.removeprefix(prefix)
            require(entry.name.startswith(prefix) and entry.isfile() and name not in seen,
                    'Лишняя, повторная или недопустимая запись в архиве')
            seen.add(name)
            content = tar.extractfile(entry).read()
            if name == 'SHA256SUMS':
                sums = content
            else:
                require(files.get(name) == content, 'Файл архива отличается от Git: '+name)
        require(seen == set(files) | {'SHA256SUMS'}, 'Архив не соответствует списку файлов в Git')
    listed = set()
    for line in sums.decode().splitlines():
        sha, _, name = line.partition('  ')
        require(name not in listed and re.fullmatch('[a-f0-9]{64}', sha), 'Ошибка описи архива')
        if name in files:
            require(digest(files[name]) == sha, 'Неверная контрольная сумма '+name)
        else:
            require(re.fullmatch(OUTPUT, name), 'Посторонний файл в описи '+name)
        listed.add(name)
    require(set(files) | {'web/dist/index.html', 'web/dist/doc.html'} <= listed, 'Неполная опись архива')


def check_asset(item, name, payload):
    require(len(item['assets']) == 1, 'У выпуска должен быть один архив')
    asset, = item['assets']
    require(asset['name'] == name and asset['state'] == 'uploaded'
            and asset['size'] == len(payload) and asset['digest'] == 'sha256:'+digest(payload),
            'Архив GitHub отличается от проверенного. Замена запрещена')


def prepare(hub, item, tag, sha, name, payload):
    marker = f'πR Doc {tag[1:]}\n\nGit `{sha}`\n\nSHA-256 `{digest(payload)}`'
    if item is None:
        item = hub.request('POST', '/releases', dict(tag_name=tag, target_commitish=sha,
                           name='πR Doc '+tag[1:], body=marker, draft=True, prerelease=False))
    require(item['tag_name'] == tag and not item['prerelease'], 'Неверный тип выпуска')
    if item['draft']:
        require(item['target_commitish'] == sha and item['body'] == marker,
                'Обнаружен чужой черновик или другие исходники')
        # GitHub иногда оставляет пустую запись после прерванной загрузки.
        if len(item['assets']) == 1:
            asset, = item['assets']
            if asset['name'] == name and asset['state'] == 'starter' and asset['size'] == 0:
                hub.request('DELETE', f"/releases/assets/{asset['id']}")
                item['assets'] = []
        if not item['assets']:
            upload = f"/releases/{item['id']}/assets?name={name}"
            item['assets'] = [hub.request('POST', upload, payload)]
    check_asset(item, name, payload)
    return item


def verify(git, hub, expected=None, built=None):
    """Сверяем программу в main и весь архив выпуска, включая тесты на дату тега."""
    refs = git.refs()
    item = hub.request('GET', '/releases/latest')
    tag = item['tag_name']
    require(tag.startswith('v') and not item['draft'] and not item['prerelease'], 'Нет стабильного выпуска')
    number(tag[1:])
    sha = tag_commit(refs, tag)
    require(sha and git.ancestor(sha, refs[MAIN]), 'Основная ветка не содержит тег выпуска')
    files = git.files(sha)
    require(tag == 'v'+version_of(files), 'Версия не совпадает с тегом')
    if refs[MAIN] != sha:
        current = git.files(refs[MAIN])
        changed = {p for p in set(current) | set(files) if current.get(p) != files.get(p)}
        require(all(p.startswith('test/') and p.endswith('.mjs') for p in changed)
                and inputs(current) == inputs(files), 'Исходники редактора в main отличаются от выпуска')
        if changed:
            print('Обновлённые тесты после выпуска:', ', '.join(sorted(changed)))
    if expected:
        require((tag, sha) == expected, 'Опубликован другой выпуск или коммит')
    name = f'pir-doc-{tag[1:]}.tar.gz'
    payload = hub.download(tag, name)
    check_asset(item, name, payload)
    check_archive(files, payload)
    if built is not None:
        require(payload == built, 'По публичной ссылке отдаются другие байты, чем в проверенной сборке')
    print(f"main {refs[MAIN]} | {tag} {sha} | {name} SHA-256 {digest(payload)}")


def publish(git, hub, sha, trigger, payload):
    refs = git.refs()
    files = git.files(sha)
    version = version_of(files)
    tag = 'v'+version
    name = f'pir-doc-{version}.tar.gz'
    require(trigger in (BRANCH+tag, TAGS+tag), 'Имя ветки выпуска или тега не совпадает с версией')
    require((tag_commit(refs, tag) if trigger.startswith(TAGS) else refs.get(trigger)) == sha,
            'Ссылка выпуска уже изменилась')
    require(tag_commit(refs, tag) in (None, sha), 'Тег уже указывает на другой коммит')
    check_archive(files, payload)
    latest = hub.request('GET', '/releases/latest')['tag_name']
    require(latest.startswith('v') and number(latest[1:]) <= number(version),
            'Нельзя понизить версию')
    prior = tag_commit(refs, latest)
    require(prior and git.ancestor(prior, sha), 'Нет предыдущего выпуска в истории кандидата')
    item = hub.find(tag)
    if latest != tag:
        require(inputs(git.files(prior)) != inputs(files), 'В редакторе нет изменений для выпуска')
    else:
        require(item and not item['draft'] and prior == sha, 'Конфликт существующего выпуска')
    if refs[MAIN] != sha and git.ancestor(sha, refs[MAIN]):
        require(latest == tag, 'Основная ветка уже ушла вперёд')
        return verify(git, hub, (tag, sha), payload)
    require(git.ancestor(refs[MAIN], sha), 'Выпуск не содержит текущую main')
    item = prepare(hub, item, tag, sha, name, payload)
    before = git.refs()
    require(all(before.get(r) == refs.get(r) for r in (MAIN, trigger, TAGS+tag)),
            'Ссылки на GitHub изменились во время подготовки')
    if refs[MAIN] != sha or not tag_commit(refs, tag):
        git.push(sha, tag, refs.get(TAGS+tag))
    current = git.refs()
    require(current[MAIN] == tag_commit(current, tag) == sha, 'main и тег не совпадают')
    if item['draft']:
        hub.request('PATCH', f"/releases/{item['id']}", dict(draft=False, make_latest='true'))
    # После публикации запись и публичная ссылка могут стать видимы с задержкой.
    for delay in (0, 3, 8, 15):
        if delay:
            time.sleep(delay)
        try:
            return verify(git, hub, (tag, sha), payload)
        except (URLError, TimeoutError, ValueError):
            if delay == 15:
                raise
            print('Ожидание публичного выпуска…')


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument('--publish', type=Path, help='Проверенный архив сборки GitHub Actions')
    mode.add_argument('--compare', type=Path, help='Сверить байты сборки с опубликованным архивом')
    args = cli.parse_args()
    git = Git(Path.cwd())
    require(git.run('remote', 'get-url', 'origin').removesuffix('.git') == ORIGIN, 'Неизвестный origin')
    hub = GitHub(os.environ.get('GITHUB_TOKEN'))
    if args.publish:
        require(os.environ.get('GITHUB_REPOSITORY') == REPO and hub.token, 'Нужен токен рабочего процесса πR Doc')
        require(git.run('remote', 'get-url', '--push', '--all', 'origin').removesuffix('.git') == ORIGIN,
                'Недопустимый адрес публикации')
        payload = args.publish.read_bytes()
        require(digest(payload) == os.environ['SOURCE_SHA256'], 'Архив изменился после тестов')
        publish(git, hub, os.environ['GITHUB_SHA'], os.environ['GITHUB_REF'], payload)
    else:
        verify(git, hub, built=args.compare.read_bytes() if args.compare else None)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.CalledProcessError) as error:
        sys.exit(f'Проверка или выпуск πR Doc прерваны: {error}')
