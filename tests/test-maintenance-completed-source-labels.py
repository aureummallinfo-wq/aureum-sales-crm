#!/usr/bin/env python3
"""Pure guard tests; live flock and protected-file tests run on Linux QA only."""
import copy
import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import Mock, patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('maintenance_lock', ROOT / 'scripts' / 'maintenance-deploy-lock.py')
lock = importlib.util.module_from_spec(spec)
if sys.platform == 'win32':
    # The pure validator never calls fcntl. The actual interlock is Linux-only.
    with patch.dict(sys.modules, {'fcntl': types.ModuleType('fcntl')}):
        spec.loader.exec_module(lock)
else:
    spec.loader.exec_module(lock)


class CompletedSourceLabels(unittest.TestCase):
    def setUp(self):
        self.container = 'aureum-sales-crm'
        self.revision = '1' * 40
        self.image = 'sha256:' + '2' * 64
        self.plan = '3' * 64
        self.session = 'release-123456789-' + self.revision[:12]
        self.image_labels = {lock.REVISION: self.revision, 'org.example.unchanged': 'value'}
        self.labels = {**self.image_labels, lock.SOURCE_PRODUCTION: 'source-tag-maintenance',
                       lock.SOURCE_SESSION_LABEL: self.session, lock.SOURCE_STAGE: 'final'}
        self.journal = {'version': 1, 'session': self.session, 'release': self.revision,
                        'plan': self.plan, 'phase': 'COMPLETED'}
        self.coordinator = {'ack': 'PRODUCTION_SOURCE_TAG_MAINTENANCE', 'session': self.session,
                            'releaseSha': self.revision, 'imageId': self.image, 'planDigest': self.plan,
                            'appName': self.container, 'sessionDir': lock.ROOT + '/' + self.session,
                            'journalDir': lock.JOURNAL}
        self.evidence = Mock(return_value=(self.journal, self.coordinator))

    def check(self):
        lock.validate_completed_source_labels(self.container, self.image, self.labels, self.image_labels, self.evidence)

    def test_exact_completed_final_labels(self):
        self.check()
        self.evidence.assert_called_once_with(self.session)

    def test_changed_missing_extra_or_private_labels_rejected_before_evidence(self):
        for change in (
            {lock.SOURCE_STAGE: 'private'}, {lock.SOURCE_PRODUCTION: 'other'},
            {lock.SOURCE_SESSION_LABEL: '../invalid'}, {lock.SOURCE_SESSION_LABEL: 'release-12-' + '9' * 12},
            {lock.SOURCE_SESSION_LABEL: 'release-0-' + self.revision[:12]},
            {lock.REVISION:'4'*40}, {'org.example.unchanged': 'changed'}, {'unapproved': 'extra'},
            {'org.example.unchanged': None},
        ):
            with self.subTest(change=change):
                self.setUp()
                self.labels.update(change)
                with self.assertRaises(ValueError):
                    self.check()
                self.evidence.assert_not_called()
        self.setUp()
        for label in list(self.labels):
            with self.subTest(missing=label):
                original = self.labels.copy()
                self.labels.pop(label)
                with self.assertRaises(ValueError):
                    self.check()
                self.labels = original

    def test_rejects_label_markers_even_if_they_appear_in_image(self):
        self.image_labels[lock.SOURCE_STAGE] = 'final'
        with self.assertRaises(ValueError):
            self.check()
        self.evidence.assert_not_called()

    def test_rejects_nonproduction_identity_and_nonstring_labels(self):
        for field, value in (('container','wrong-app'), ('image','sha256:123'),
                             ('labels',[]), ('image_labels',None)):
            with self.subTest(field=field):
                self.setUp()
                setattr(self,field,value)
                with self.assertRaises(ValueError):
                    self.check()
                self.evidence.assert_not_called()

    def test_journal_binding(self):
        for field, value in (('version',2),('session','wrong'),('release','5'*40),
                             ('plan','wrong'),('plan','6'*64),('phase','LIVE_READY')):
            with self.subTest(field=field,value=value):
                original=copy.deepcopy(self.journal)
                self.journal[field]=value
                with self.assertRaises(ValueError):
                    self.check()
                self.journal.clear(); self.journal.update(original)

    def test_coordinator_binding(self):
        for field in self.coordinator.keys():
            with self.subTest(field=field):
                original=self.coordinator[field]
                self.coordinator[field]='wrong'
                with self.assertRaises(ValueError):
                    self.check()
                self.coordinator[field]=original

    def test_missing_evidence_fails_closed(self):
        self.evidence.side_effect=FileNotFoundError('missing protected evidence')
        with self.assertRaises(FileNotFoundError):
            self.check()

    def test_deploy_exception_is_current_ordinary_release_only(self):
        script=(ROOT / 'scripts' / 'deploy-vps-release.sh').read_text(encoding='utf-8')
        self.assertIn('"$field" = Labels && "$name" = "$container_name" && "$name" = aureum-sales-crm && "$migration_mode" = require-current && "$source_backfill_mode" = off && "$from_container" != "$from_image"',script)
        self.assertIn('python3 "$lock_helper" --check-source-labels "$name" "$image_id"',script)
        self.assertIn('assert_image_defaults "$candidate_name" "$built_image_id"',script)
        self.assertIn('test "$from_container" = "$from_image" || die "Unsupported runtime override',script)


class CompletedArchivePairs(unittest.TestCase):
    def setUp(self):
        self.source_release='1'*40
        self.session='release-123-'+self.source_release[:12]
        self.next_release='2'*40
        self.prefix=lock.POST_SOURCE_ARCHIVE_PREFIX+self.next_release
        self.intent_name=self.prefix+'.intent.json'
        self.evidence_name=self.prefix+'.evidence.json'
        self.intent={'containerId':'3'*64,'imageId':'sha256:'+'4'*64,'revision':'5'*40,
                     'liveId':'6'*64,'liveImageId':'sha256:'+'7'*64,'liveRevision':self.source_release,
                     'sourceSession':self.session,'from':'aureum-sales-crm.previous',
                     'to':'aureum-sales-crm.previous.archive-'+'3'*12,
                     'nextRelease':self.next_release,'phase':'ARCHIVE_INTENT'}
        self.evidence={**self.intent,'phase':'ARCHIVED'}
        self.files={self.intent_name:self.intent,self.evidence_name:self.evidence}

    def check(self,names=None):
        lock.check_archive_pairs(self.files if names is None else names,self.session,self.source_release,self.files.__getitem__)

    def test_empty_or_exact_complete_pair_is_valid(self):
        self.check([])
        self.check(['coordinator.json','manifest.json',self.intent_name,self.evidence_name])

    def test_unmatched_or_malformed_archive_evidence_fails_closed(self):
        for names in ([self.intent_name],[self.evidence_name],
                      [self.intent_name,self.evidence_name,self.intent_name],
                      [self.intent_name,self.evidence_name,lock.POST_SOURCE_ARCHIVE_PREFIX+'bad.json'],
                      [self.prefix+'.INTENT.json',self.evidence_name]):
            with self.subTest(names=names), self.assertRaises(ValueError):
                self.check(names)

    def test_mismatched_phase_value_or_schema_fails_closed(self):
        for field in self.evidence.keys():
            with self.subTest(field=field):
                old=self.evidence[field]
                self.evidence[field]='wrong'
                with self.assertRaises(ValueError):self.check()
                self.evidence[field]=old
        self.evidence['unexpected']='value'
        with self.assertRaises(ValueError):self.check()

    def test_matched_but_invalid_archive_provenance_fails_closed(self):
        for field,value in (('containerId','bad'),('liveId',self.intent['containerId']),('imageId','bad'),
                            ('liveImageId',self.intent['imageId']),('revision',self.source_release),
                            ('liveRevision','9'*40),('sourceSession','wrong'),('from','wrong'),
                            ('to','wrong'),('nextRelease','9'*40)):
            with self.subTest(field=field):
                old=self.intent[field]
                self.intent[field]=self.evidence[field]=value
                with self.assertRaises(ValueError):self.check()
                self.intent[field]=self.evidence[field]=old

    def test_duplicate_json_keys_are_refused(self):
        with self.assertRaises(ValueError):lock.strict_json(b'{"phase":"ARCHIVE_INTENT","phase":"ARCHIVED"}')


if __name__ == '__main__':
    unittest.main(verbosity=2)
