import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location('journal', pathlib.Path(__file__).with_name('maintenance-phase-journal.py'))
journal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journal)


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.record = {'version': 1, 'session': 'session_01', 'release': 'a' * 40,
                       'plan': 'b' * 64, 'phase': 'PREPARED'}

    def test_only_adjacent_transitions(self):
        self.assertEqual(journal.next_record(self.record, 'PREPARED', 'FREEZE_INTENT')['phase'], 'FREEZE_INTENT')
        with self.assertRaises(ValueError):
            journal.next_record(self.record, 'PREPARED', 'WRITE_INTENT')
        with self.assertRaises(ValueError):
            journal.next_record(self.record, 'FROZEN', 'WRITE_INTENT')

    def test_possible_write_never_returns_to_old_release(self):
        for phase in journal.PHASES[journal.PHASES.index('WRITE_INTENT'):]:
            self.assertEqual(journal.recovery_for(phase), 'FORWARD_ONLY')
        self.assertEqual(journal.recovery_for('FROZEN'), 'VERIFY_AND_RESTORE_ACCESS_BEFORE_RESTART')

    def test_malformed_or_extra_record_fields_rejected(self):
        for record in ({**self.record, 'phase': 'BAD'}, {**self.record, 'release': 'A' * 40},
                       {**self.record, 'plan': 'x' * 64}, {**self.record, 'extra': 'value'}):
            with self.assertRaises(ValueError):
                journal.validate_record(record)


if __name__ == '__main__':
    unittest.main()
