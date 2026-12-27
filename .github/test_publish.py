"""Публикация в изолированный Git и имитация ответов GitHub без сети и ключей."""

import copy
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import publish as pub


class FakeGitHub(pub.GitHub):
    def __init__(self):
        self.items = []
        self.events = []
        self.archive = None
        self.fail_publish = False

    def request(self, method, path, data=None):
        if method == 'GET':
            if path == '/releases/latest':
                return copy.deepcopy(next(item for item in reversed(self.items) if not item['draft']))
            if path.startswith('/releases?'):
                return copy.deepcopy(self.items)
        if method == 'POST' and path == '/releases':
            self.events.append('draft')
            self.items.append({**data, 'id': len(self.items)+1, 'assets': []})
        elif method == 'POST' and '/assets?' in path:
            self.events.append('upload')
            self.archive = data
            self.items[-1]['assets'] = [dict(name=path.split('name=')[1], state='uploaded',
                                             size=len(data), digest='sha256:' + pub.digest(data))]
            return copy.deepcopy(self.items[-1]['assets'][0])
        elif method == 'DELETE' and path == '/releases/assets/123':
            self.events.append('clean-starter')
            self.items[-1]['assets'] = []
            return None
        elif method == 'PATCH' and path == '/releases/2':
            self.events.append('publish')
            if self.fail_publish:
                raise TimeoutError('потеря соединения')
            self.items[-1].update(data)
        else:
            raise AssertionError((method, path))
        return copy.deepcopy(self.items[-1])

    def download(self, tag, name):
        return self.archive


class Publication(unittest.TestCase):
    def setUp(self):
        # Не выводим ссылки имитации как события настоящего выпуска в журнал CI.
        self.enterContext(redirect_stdout(StringIO()))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.origin = self.root / 'remote.git'
        for repo in [self.root / 'local.git', self.origin]:
            subprocess.run(['git', 'init', '-q', '--bare', '--initial-branch=main', repo], check=True)
        self.git = pub.Git(self.root / 'local.git')
        self.git.run('remote', 'add', 'origin', str(self.origin))
        self.base = self.commit('0.1.5', 'первый')
        self.git.run('push', 'origin', self.base+':refs/heads/main', self.base+':refs/tags/v0.1.5')
        self.hub = FakeGitHub()
        self.hub.items.append(dict(id=1, tag_name='v0.1.5', draft=False, prerelease=False, assets=[]))
        self.sha = self.commit('0.1.6', 'второй', self.base)
        self.hub.archive = self.archive
        self.trigger = 'refs/heads/release/v0.1.6'
        self.git.run('push', 'origin', self.sha+':'+self.trigger)

    def commit(self, version, text, parent=None, test='сценарий'):
        files = {'package.json': json.dumps({'version': version}).encode(),
                 'package-lock.json': b'{"packages":{"":{}}}',
                 'server/index.mjs': text.encode(), 'web/index.html': b'html',
                 'test/e2e.mjs': test.encode()}
        def run(*args, data=b''):
            return subprocess.check_output(['git', '-C', str(self.git.root), '-c', 'user.name=Test',
                                            '-c', 'user.email=test@example.invalid', *args], input=data).strip()
        for name, body in files.items():
            obj = run('hash-object', '-w', '--stdin', data=body)
            run('update-index', '--add', '--cacheinfo', '100644', obj, name)
        tree = run('write-tree')
        commit = run('commit-tree', tree, *(['-p', parent] if parent else []), '-m', version).decode()
        entries = {**files, 'web/dist/index.html': b'index', 'web/dist/doc.html': b'doc'}
        files['SHA256SUMS'] = ''.join(pub.digest(b)+'  '+n+'\n' for n, b in entries.items()).encode()
        self.archive = pub.release_archive(version, files)[1]
        return commit

    def publish(self):
        pub.publish(self.git, self.hub, self.sha, self.trigger, self.archive)

    def test_release_and_repeat(self):
        self.publish()
        self.publish()
        self.assertEqual(self.hub.events, ['draft', 'upload', 'publish'])
        self.assertEqual(self.git.refs()['refs/heads/main'], self.sha)
        self.assertEqual(self.git.refs()['refs/tags/v0.1.6'], self.sha)
        self.assertFalse(self.hub.items[-1]['draft'])

    def test_interrupted_after_atomic_push(self):
        self.hub.fail_publish = True
        with self.assertRaises(TimeoutError):
            self.publish()
        self.assertEqual(self.git.refs()['refs/tags/v0.1.6'], self.sha)
        self.hub.fail_publish = False
        self.publish()
        self.assertEqual(self.hub.events, ['draft', 'upload', 'publish', 'publish'])

    def test_atomic_rejection_keeps_main_and_draft(self):
        hook = self.origin / 'hooks/update'
        hook.write_text('#!/bin/sh\ntest "$1" != refs/tags/v0.1.6\n')
        hook.chmod(0o755)
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish()
        self.assertEqual(self.git.refs()['refs/heads/main'], self.base)
        self.assertNotIn('refs/tags/v0.1.6', self.git.refs())
        self.assertEqual(self.hub.events, ['draft', 'upload'])
        hook.unlink()
        self.publish()
        self.assertEqual(self.hub.events, ['draft', 'upload', 'publish'])

    def test_wrong_tag_never_replaced(self):
        self.git.run('push', 'origin', self.base+':refs/tags/v0.1.6')
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.hub.events, [])
        self.assertEqual(self.git.refs()['refs/heads/main'], self.base)

    def test_old_tag_only_flow(self):
        self.trigger = 'refs/tags/v0.1.6'
        self.git.run('push', 'origin', self.sha+':'+self.trigger)
        self.publish()
        self.assertEqual(self.git.refs()['refs/heads/main'], self.sha)

    def test_existing_annotated_tag_keeps_its_object(self):
        self.trigger = 'refs/tags/v0.1.6'
        self.git.run('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                     'tag', '-a', 'v0.1.6', '-m', 'кандидат', self.sha)
        obj = self.git.run('rev-parse', self.trigger)
        self.git.run('push', 'origin', self.trigger)
        self.publish()
        self.assertEqual(self.git.refs()[self.trigger], obj)
        self.assertEqual(self.git.refs()['refs/heads/main'], self.sha)

    def test_partial_upload_resumes_only_own_draft(self):
        with patch.object(self.git, 'push', side_effect=TimeoutError), self.assertRaises(TimeoutError):
            self.publish()
        draft = self.hub.items[-1]
        draft['assets'][0].update(state='starter', size=0, id=123)
        marker, draft['body'] = draft['body'], 'чужой черновик'
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.hub.events, ['draft', 'upload'])
        draft['body'] = marker
        self.publish()
        self.assertEqual(self.hub.events, ['draft', 'upload', 'clean-starter', 'upload', 'publish'])

    def test_main_moved_and_trigger_changed(self):
        self.git.run('push', 'origin', self.sha+':refs/heads/main')
        other = self.commit('0.1.7', 'другой выпуск', self.sha)
        self.git.run('push', 'origin', other+':refs/heads/main')
        with self.assertRaises(ValueError):
            self.publish()
        self.git.run('push', 'origin', other+':'+self.trigger)
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.hub.events, [])

    def test_check_default_branch_content(self):
        self.publish()
        shipped = self.archive
        child = self.commit('0.1.6', 'второй', self.sha, test='новый сценарий')
        self.git.run('push', 'origin', child+':refs/heads/main')
        pub.verify(self.git, self.hub, built=shipped)
        with self.assertRaisesRegex(ValueError, 'байты'):
            pub.verify(self.git, self.hub, built=self.archive)
        changed = self.commit('0.1.6', 'правка без выпуска', child)
        self.git.run('push', 'origin', changed+':refs/heads/main')
        with self.assertRaisesRegex(ValueError, 'отличаются'):
            pub.verify(self.git, self.hub)

    def test_damaged_upload_never_advances_refs(self):
        with patch.object(self.git, 'push', side_effect=TimeoutError), self.assertRaises(TimeoutError):
            self.publish()
        self.hub.items[-1]['assets'][0]['digest'] = 'sha256:' + '0'*64
        with self.assertRaises(ValueError):
            self.publish()
        self.assertNotIn('refs/tags/v0.1.6', self.git.refs())
        self.assertEqual(self.git.refs()['refs/heads/main'], self.base)

    def test_check_new_build_against_public_bytes(self):
        self.publish()
        pub.verify(self.git, self.hub, built=self.archive)
        with self.assertRaisesRegex(ValueError, 'байты'):
            pub.verify(self.git, self.hub, built=self.archive + b'!')
        self.assertEqual(self.hub.events, ['draft', 'upload', 'publish'])

    def test_extra_version_not_accepted(self):
        self.trigger = 'refs/heads/release/v0.1.7'
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.hub.events, [])

    def test_wrong_archive(self):
        self.commit('0.1.6', 'подмена', self.base)
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.hub.events, [])

    def test_version_bump_only(self):
        self.sha = self.commit('0.1.7', 'первый', self.base)
        self.trigger = 'refs/heads/release/v0.1.7'
        self.git.run('push', 'origin', self.sha+':'+self.trigger)
        with self.assertRaisesRegex(ValueError, 'изменен'):
            self.publish()
        self.assertEqual(self.hub.events, [])

    def test_different_published_asset(self):
        self.publish()
        self.hub.items[-1]['assets'][0]['digest'] = 'sha256:' + '0'*64
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.hub.events, ['draft', 'upload', 'publish'])


if __name__ == '__main__':
    unittest.main()
