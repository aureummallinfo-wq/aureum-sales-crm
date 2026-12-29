"""Pure synthetic Docker/journal tests; no access to production or containers."""
import copy
import importlib.util
import json
from pathlib import Path
import re
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('archive_guard', Path(__file__).resolve().parents[4] / 'scripts/archive-completed-source-rollback.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)

LIVE = '1' * 64
OLD = '2' * 64
DB = '3' * 64
PRIVATE = '4' * 64
IMAGE = 'sha256:' + '5' * 64
OLD_IMAGE = 'sha256:' + '6' * 64
SOURCE = 'a' * 40
PREDECESSOR = 'b' * 40
NEXT = 'c' * 40
PLAN = 'd' * 64
SESSION = 'release-123456-' + SOURCE[:12]
ARCHIVE = guard.PREVIOUS + '.archive-' + OLD[:12]


def state(running):
    return {'Running': running, 'Paused': False, 'Restarting': False, 'Dead': False,
            'Status': 'running' if running else 'exited', 'Pid': 200 if running else 0}


def fixture():
    labels = {guard.REV: SOURCE, 'other': 'unchanged'}
    prior_labels = {guard.REV: PREDECESSOR, 'other': 'unchanged'}
    stage_labels = {**labels, guard.MARKER: 'source-tag-maintenance', guard.SESSION: SESSION}
    specs = [{'Type': k, 'Source': a, 'Target': b} for k, a, b in sorted(guard.MOUNTS)]
    mounts = [{'Type': k, 'Source': a, 'Destination': b, 'RW': True} for k, a, b in sorted(guard.MOUNTS)]

    def app(id_, name, img, item_labels, running):
        return {'Id': id_, 'Name': '/' + name, 'Image': img, 'State': state(running),
                'Mounts': copy.deepcopy(mounts), 'Config': {'Cmd': ['node', 'backend/crm-api-server.js', ''], 'Labels': item_labels},
                'HostConfig': {'NetworkMode': 'host', 'Binds': None, 'Mounts': copy.deepcopy(specs),
                               'RestartPolicy': {'Name': 'unless-stopped', 'MaximumRetryCount': 0}}}

    live = app(LIVE, guard.APP, IMAGE, {**stage_labels, guard.STAGE: 'final'}, True)
    old = app(OLD, guard.PREVIOUS, OLD_IMAGE, prior_labels.copy(), False)
    private = app(PRIVATE, guard.PRIVATE, IMAGE, {**stage_labels, guard.STAGE: 'private'}, False)
    private['HostConfig']['NetworkMode'] = 'container:' + DB
    private['HostConfig']['RestartPolicy'] = {'Name': 'no', 'MaximumRetryCount': 0}
    pg = {'Id': DB, 'Name': '/' + guard.PG, 'State': state(True), 'HostConfig': {'NetworkMode': 'aureum-db'},
          'Config': {'Labels': {}}}
    return ({LIVE: live, OLD: old, PRIVATE: private, DB: pg},
            {IMAGE: {'Id': IMAGE, 'Config': {'Labels': labels.copy()}},
             OLD_IMAGE: {'Id': OLD_IMAGE, 'Config': {'Labels': prior_labels.copy()}}},
            {'ack': 'PRODUCTION_SOURCE_TAG_MAINTENANCE', 'session': SESSION, 'releaseSha': SOURCE, 'oldReleaseSha': PREDECESSOR,
             'imageId': IMAGE, 'oldImageId': OLD_IMAGE, 'pgId': DB, 'appId': OLD, 'planDigest': PLAN, 'runId': '123456',
             'appName': guard.APP, 'pgName': guard.PG, 'sessionDir': guard.ROOT + '/' + SESSION, 'journalDir': guard.ROOT + '/journal'},
            {'version': 1, 'session': SESSION, 'release': SOURCE, 'plan': PLAN, 'phase': 'COMPLETED'})


class Fixture:
    def __init__(self):
        self.containers, self.images, self.coordinator, self.journal = fixture()
        self.events = []
        self.on_write = lambda: None
        self.rename_bad = False

    def docker(self, args):
        if args[:2] == ['container', 'inspect']:
            item = self.containers.get(args[2]) or next(x for x in self.containers.values() if x['Name'] == '/' + args[2])
            return json.dumps([item]).encode()
        if args[:2] == ['image', 'inspect']:
            return json.dumps([self.images[args[2]]]).encode()
        if args[0] == 'ps':
            query = args[-1]
            selected = self.containers.values()
            if query.startswith('name='):
                selected = [x for x in selected if re.fullmatch(query[5:], x['Name'])]
            else:
                self.assert_query(query)
                selected = [x for x in selected if x['State']['Running'] and x['Config']['Labels'].get(guard.SESSION) == SESSION]
            return ''.join(x['Id'] + '\n' for x in selected).encode()
        if args[0] == 'rename':
            assert args == ['rename', OLD, ARCHIVE]
            self.events.append(tuple(args))
            self.containers[OLD]['Name'] = '/' + ARCHIVE
            if self.rename_bad:
                self.containers[OLD]['State']['Paused'] = True
            return b''
        raise AssertionError('Unexpected mutating Docker command: ' + args[0])

    def assert_query(self, query):
        assert query == 'label=' + guard.SESSION + '=' + SESSION

    def validate(self, name):
        return guard.validate(self.docker, self.coordinator, self.journal, SESSION, LIVE, OLD, name)

    def write(self, name, evidence):
        self.events.append(('write', name, evidence.copy()))
        self.on_write()

    def health(self):
        self.events.append(('health',))

    def archive(self, actual=True):
        return guard.archive(self.docker, self.validate, self.write, self.health, NEXT, actual)


class ArchiveGuardTests(unittest.TestCase):
    def test_readonly_preflight(self):
        f = Fixture()
        result = f.archive(False)
        self.assertEqual(result['containerId'], OLD)
        self.assertEqual(result['to'], ARCHIVE)
        self.assertEqual(f.events, [('health',)])
        self.assertEqual(f.containers[OLD]['Name'], '/' + guard.PREVIOUS)

    def test_exact_archive_preserves_identity_and_orders_intent(self):
        f = Fixture()
        result = f.archive()
        self.assertEqual(result['containerId'], OLD)
        self.assertEqual(f.containers[OLD]['Name'], '/' + ARCHIVE)
        self.assertEqual(f.containers[OLD]['Image'], OLD_IMAGE)
        self.assertFalse(f.containers[OLD]['State']['Running'])
        self.assertEqual([e[0] for e in f.events], ['health', 'write', 'health', 'rename', 'health', 'write'])
        self.assertEqual(f.events[1][2]['phase'], 'ARCHIVE_INTENT')
        self.assertEqual(f.events[-1][2]['phase'], 'ARCHIVED')
        self.assertEqual(f.events[1][2]['nextRelease'], NEXT)

    def test_fail_closed_on_any_provenance_or_state_mismatch(self):
        for name, mutation in [
            ('wrong coordinator app', lambda f: f.coordinator.update(appId='8' * 64)),
            ('wrong old revision', lambda f: f.coordinator.update(oldReleaseSha='8' * 40)),
            ('unfinished journal', lambda f: f.journal.update(phase='LIVE_READY')),
            ('wrong journal plan', lambda f: f.journal.update(plan='8' * 64)),
            ('wrong live marker', lambda f: f.containers[LIVE]['Config']['Labels'].update({guard.STAGE: 'private'})),
            ('unreviewed live label', lambda f: f.containers[LIVE]['Config']['Labels'].update({'arbitrary': 'extra'})),
            ('running previous', lambda f: f.containers[OLD].update(State=state(True))),
            ('paused previous', lambda f: f.containers[OLD]['State'].update(Paused=True)),
            ('restarting previous', lambda f: f.containers[OLD]['State'].update(Restarting=True)),
            ('nonzero previous pid', lambda f: f.containers[OLD]['State'].update(Pid=1)),
            ('wrong previous image', lambda f: f.containers[OLD].update(Image=IMAGE)),
            ('wrong previous mount', lambda f: f.containers[OLD]['Mounts'][0].update(RW=False)),
            ('wrong previous command', lambda f: f.containers[OLD]['Config']['Cmd'].append('different')),
            ('wrong DB', lambda f: f.coordinator.update(pgId='8' * 64)),
            ('running private', lambda f: f.containers[PRIVATE].update(State=state(True))),
            ('wrong private namespace', lambda f: f.containers[PRIVATE]['HostConfig'].update(NetworkMode='host')),
            ('wrong private label', lambda f: f.containers[PRIVATE]['Config']['Labels'].update({guard.SESSION: 'other'})),
            ('final-name collision', lambda f: f.containers[PRIVATE].update(Name='/' + guard.FINAL)),
            ('hidden running duplicate', lambda f: f.containers.update({'8' * 64: {**copy.deepcopy(f.containers[LIVE]), 'Id': '8' * 64, 'Name': '/unexpected'}})),
            ('archive collision', lambda f: f.containers.update({'8' * 64: {**copy.deepcopy(f.containers[OLD]), 'Id': '8' * 64, 'Name': '/' + ARCHIVE}})),
        ]:
            with self.subTest(name=name):
                f = Fixture()
                mutation(f)
                with self.assertRaises(ValueError):
                    f.archive()
                self.assertFalse(any(e[0] in ('write', 'rename') for e in f.events))

    def test_absent_private_candidate_is_allowed(self):
        f = Fixture()
        del f.containers[PRIVATE]
        self.assertEqual(f.archive(False)['containerId'], OLD)

    def test_changed_identity_after_intent_never_renames(self):
        f = Fixture()
        f.on_write = lambda: f.containers[OLD]['State'].update(Restarting=True)
        with self.assertRaises(ValueError):
            f.archive()
        self.assertFalse(any(e[0] == 'rename' for e in f.events))
        self.assertEqual(sum(e[0] == 'write' for e in f.events), 1)

    def test_postrename_failed_verification_never_records_archived_evidence(self):
        f = Fixture()
        f.rename_bad = True
        with self.assertRaises(ValueError):
            f.archive()
        self.assertEqual([e[0] for e in f.events], ['health', 'write', 'health', 'rename'])

    def test_readiness_failure_never_renames(self):
        f = Fixture()
        with self.assertRaises(ValueError):
            guard.archive(f.docker, f.validate, f.write, lambda: guard.need(False, 'not ready'), NEXT, True)
        self.assertFalse(f.events)

    def test_duplicate_json_keys_refused(self):
        with self.assertRaises(ValueError):
            guard.strict_json(b'{"session":"a","session":"b"}')


if __name__ == '__main__':
    unittest.main(verbosity=2)
