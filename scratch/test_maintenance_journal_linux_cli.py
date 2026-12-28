"""Disposable Linux CLI checks; creates a private test directory under /root."""
import fcntl
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SCRIPT = pathlib.Path(__file__).with_name("maintenance-phase-journal.py")
SESSION = "qa_session_01"
RELEASE = "a" * 40
PLAN = "b" * 64


class LinuxJournalChecks(unittest.TestCase):
    def setUp(self):
        if os.geteuid() != 0 or not sys.platform.startswith("linux"):
            self.skipTest("Disposable Linux root runner required")
        self.tmp = tempfile.TemporaryDirectory(prefix="aureum-journal-qa-", dir="/root")
        self.directory = pathlib.Path(self.tmp.name)
        self.args = [sys.executable, str(SCRIPT), "--directory", str(self.directory),
                     "--session", SESSION, "--release", RELEASE, "--plan", PLAN]

    def tearDown(self):
        if hasattr(self, "tmp"):
            self.tmp.cleanup()

    def run_cli(self, action, *args):
        return subprocess.run(self.args[:2] + [action] + self.args[2:] + list(args),
                              text=True, capture_output=True, check=False)

    def test_durable_file_permissions_and_strict_transition(self):
        self.assertEqual(self.run_cli("init").returncode, 0)
        journal = self.directory / (SESSION + ".json")
        self.assertEqual(stat.S_IMODE(journal.stat().st_mode), 0o600)
        self.assertEqual(journal.stat().st_uid, 0)
        self.assertNotEqual(self.run_cli("advance", "--from-phase", "PREPARED",
                                         "--to-phase", "WRITE_INTENT").returncode, 0)
        self.assertEqual(self.run_cli("advance", "--from-phase", "PREPARED",
                                      "--to-phase", "FREEZE_INTENT").returncode, 0)
        self.assertIn("VERIFY_AND_RESTORE_ACCESS_BEFORE_RESTART", self.run_cli("status").stdout)
        self.assertEqual(stat.S_IMODE(journal.stat().st_mode), 0o600)
        journal.chmod(0o644)
        self.assertNotEqual(self.run_cli("status").returncode, 0)

    def test_nonblocking_lock_and_symlink_rejection(self):
        self.assertEqual(self.run_cli("init").returncode, 0)
        with (self.directory / (SESSION + ".lock")).open("r+") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertNotEqual(self.run_cli("status").returncode, 0)
        journal = self.directory / (SESSION + ".json")
        saved = self.directory / "saved-record"
        journal.rename(saved)
        journal.symlink_to(saved)
        self.assertNotEqual(self.run_cli("status").returncode, 0)

    def test_private_directory_required(self):
        self.directory.chmod(0o750)
        self.assertNotEqual(self.run_cli("init").returncode, 0)
        self.directory.chmod(0o700)
        self.assertEqual(self.run_cli("init").returncode, 0)

    def test_write_all_calls_fsync(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("journal_cli_qa", SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        path = self.directory / "write-check"
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            original_fsync = os.fsync
            with mock.patch.object(module.os, "fsync", wraps=original_fsync) as synced:
                module.write_all(fd, "test")
                synced.assert_called_once_with(fd)
        finally:
            os.close(fd)


if __name__ == "__main__":
    unittest.main()
