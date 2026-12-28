import importlib.util
import ipaddress
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

MODULE_PATH = Path(__file__).with_name("hba_freeze_controller.py")
SPEC = importlib.util.spec_from_file_location("hba_freeze_controller", MODULE_PATH)
controller = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(controller)


class NetworkRules(unittest.TestCase):
    def test_rules_cover_every_address_except_exact_maintenance_loopbacks(self):
        networks = [ipaddress.ip_network(x) for x in controller.non_loopback_networks()]
        for version, max_size, excluded in ((4, 2**32, "127.0.0.1"), (6, 2**128, "::1")):
            chosen = sorted((x for x in networks if x.version == version), key=lambda x: int(x.network_address))
            self.assertEqual(sum(x.num_addresses for x in chosen), max_size - 1)
            self.assertFalse(any(ipaddress.ip_address(excluded) in n for n in chosen))
            self.assertTrue(all(int(a.broadcast_address) < int(b.network_address) for a, b in zip(chosen, chosen[1:])))
        self.assertTrue(any(ipaddress.ip_address("172.19.0.1") in n for n in networks if n.version == 4))
        self.assertTrue(any(ipaddress.ip_address("::ffff:127.0.0.1") in n for n in networks if n.version == 6))

    def test_render_preserves_exact_original_and_adds_only_scoped_rejects(self):
        original = b"local all all trust\nhost all all 0.0.0.0/0 scram-sha-256\n"
        result = controller.render_freeze(original, "all", "test_session_01")
        prefix = result[: -len(original)].decode("ascii").splitlines()
        self.assertEqual(result[-len(original):], original)
        self.assertTrue(prefix[0].startswith("# BEGIN"))
        self.assertTrue(prefix[-1].startswith("# END"))
        self.assertTrue(all(x.startswith('host "all" all ') and x.endswith(" reject") for x in prefix[1:-1]))
        self.assertEqual(len(prefix) - 2, len(controller.non_loopback_networks()))

    def test_rejects_bad_names_and_existing_freeze(self):
        for invalid in ('db name', 'db" all', 'db\nlocal', 'x;drop'):
            with self.assertRaises(controller.FreezeError):
                controller.render_freeze(b"", invalid, "test_session_01")
        with self.assertRaises(controller.FreezeError):
            controller.render_freeze(controller.BEGIN + b"another", "crm", "test_session_01")
        for directive in (b"include 'extra.conf'\n", b"include_if_exists 'x'\n", b"include_dir 'hba.d'\n"):
            with self.assertRaises(controller.FreezeError):
                controller.render_freeze(directive, "crm", "test_session_01")
        self.assertIn(b"# include 'example.conf'", controller.render_freeze(b"# include 'example.conf'\n", "crm", "test_session_01"))

    def test_cluster_scope_rejects_all_databases_and_replication_without_allow_rules(self):
        original = b"local all all trust\n"
        output = controller.render_freeze(original, "crm", "test_session_01", "cluster")
        lines = output[:-len(original)].decode().splitlines()[1:-1]
        self.assertEqual(len(lines), len(controller.non_loopback_networks()) * 2)
        self.assertTrue(all(x.endswith(" reject") and (x.startswith("host all all ") or
                            x.startswith("host replication all ")) for x in lines))
        self.assertEqual(sum(x.startswith("host replication ") for x in lines), len(controller.non_loopback_networks()))

    def test_cluster_inventory_must_match_exactly(self):
        config = {"scope": "cluster", "approved_databases": ["aureum_crm", "postgres", "template1"]}
        controller.assert_inventory(config, ["aureum_crm", "postgres", "template1"])
        with self.assertRaises(controller.FreezeError):
            controller.assert_inventory(config, ["aureum_crm", "new_db", "postgres", "template1"])
        with self.assertRaises(controller.FreezeError):
            controller.assert_inventory(config, ["aureum_crm", "postgres"])

    def test_cluster_drain_query_is_not_limited_to_current_database(self):
        with mock.patch.object(controller, "sql", return_value="0") as query:
            self.assertEqual(controller.session_count({"scope": "cluster"}), 0)
            self.assertNotIn("datname=current_database()", query.call_args.args[1])
            controller.terminate_clients({"scope": "cluster"})
            self.assertNotIn("datname=current_database()", query.call_args.args[1])

    def test_enabled_subscription_or_prepared_transaction_blocks_freeze(self):
        config = {"scope": "cluster", "approved_databases": ["aureum_crm", "postgres", "template1"]}
        with mock.patch.object(controller, "sql", side_effect=["0", "1"]):
            with self.assertRaises(controller.FreezeError):
                controller.assert_no_background_write_hazards(config)
        with mock.patch.object(controller, "sql", side_effect=["1"]):
            with self.assertRaises(controller.FreezeError):
                controller.assert_no_background_write_hazards(config)


class FailureHandling(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.hba = root / "pg_hba.conf"
        self.hba.write_bytes(b"local all all trust\n")
        self.config = {"container": "pgtest", "app_container": "apptest", "data_dir": str(root),
                       "state_dir": str(root), "database": "test_db", "role": "admin", "session": "test_session_01",
                       "scope": "database", "approved_databases": []}
        self.info = SimpleNamespace(st_uid=0, st_gid=0, st_mode=0o100600)
        self.patchers = [mock.patch.object(controller, "validate_target", return_value=(self.hba, self.info)),
                         mock.patch.object(controller, "sql", return_value="before"),
                         mock.patch.object(controller, "reload_checked"),
                         mock.patch.object(controller, "probe_app_rejected"),
                         mock.patch.object(controller, "assert_no_background_write_hazards"),
                         mock.patch.object(controller, "fsync_dir"),
                         mock.patch.object(controller, "restore")]
        self.mocks = [p.start() for p in self.patchers]
        self.addCleanup(lambda: [p.stop() for p in reversed(self.patchers)])

    def test_failed_probe_restores_original_before_cutover(self):
        def install(path, content, _):
            path.write_bytes(content)
        with mock.patch.object(controller, "atomic_replace", side_effect=install), \
             mock.patch.object(controller, "probe_app_rejected", side_effect=controller.FreezeError("probe")):
            with self.assertRaises(controller.FreezeError):
                controller.freeze(self.config, 0, False)
        self.mocks[-1].assert_called_once_with(self.config, recovery_ack=False)

    def test_failed_directory_sync_after_replace_still_attempts_restore(self):
        def partial_install(path, content, _):
            path.write_bytes(content)
            raise OSError("simulated fsync failure")
        with mock.patch.object(controller, "atomic_replace", side_effect=partial_install):
            with self.assertRaises(OSError):
                controller.freeze(self.config, 0, False)
        self.mocks[-1].assert_called_once_with(self.config, recovery_ack=False)

    def test_busy_clients_abort_without_termination_by_default(self):
        def install(path, content, _):
            path.write_bytes(content)
        with mock.patch.object(controller, "atomic_replace", side_effect=install), \
             mock.patch.object(controller, "session_count", return_value=1), \
             mock.patch.object(controller, "terminate_clients") as terminate:
            with self.assertRaises(controller.FreezeError):
                controller.freeze(self.config, 0, False)
        terminate.assert_not_called()
        self.mocks[-1].assert_called_once_with(self.config, recovery_ack=False)

    def test_cutover_requires_explicit_ack_before_restoring_access(self):
        original = b"local all all trust\n"
        state = {"phase": "cutover_started", "file": {"uid": 0, "gid": 0, "mode": 0o600},
                 "frozen_hash": "x"}
        with mock.patch.object(controller, "state_read", return_value=(state, original)), \
             mock.patch.object(controller, "atomic_replace") as replace:
            with self.assertRaises(controller.FreezeError):
                # Use the real function, not the global mock used by freeze tests.
                self.patchers[-1].stop()
                try:
                    controller.restore(self.config, recovery_ack=False)
                finally:
                    self.patchers[-1].start()
        replace.assert_not_called()

    def test_hba_changed_by_another_actor_is_not_overwritten(self):
        self.hba.write_bytes(b"changed by outside administrator\n")
        info = SimpleNamespace(st_mode=0o100600, st_gid=0)
        with mock.patch.object(controller, "secure_file", return_value=info):
            with self.assertRaises(controller.FreezeError):
                controller.atomic_replace(self.hba, b"new", {"uid": 0, "gid": 0, "mode": 0o600,
                                                               "expected_hash": controller.digest(b"older")})
        self.assertEqual(self.hba.read_bytes(), b"changed by outside administrator\n")


if __name__ == "__main__":
    unittest.main()
