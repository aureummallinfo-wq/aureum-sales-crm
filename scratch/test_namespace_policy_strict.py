import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('namespace_inventory', Path(__file__).with_name('maintenance-netns-inventory.py'))
inventory = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory)

class InventoryPolicy(unittest.TestCase):
    def test_known_idle_pg_worker(self):
        processes={1:(0,1,2,3,b'postgres'),2:(1,2,2,3,b'postgres: checkpointer')}
        self.assertEqual(inventory.unknown_processes(processes,{1},1), [])

    def test_maintenance_child_is_denied_even_same_inode(self):
        processes={1:(0,1,2,3,b'postgres'),10:(0,1,4,5,b'sh'),11:(10,2,4,5,b'sleep')}
        self.assertEqual(inventory.unknown_processes(processes,{1,10},1), [11])

    def test_unknown_pg_descendant_is_denied(self):
        processes={1:(0,1,2,3,b'postgres'),2:(1,2,2,3,b'postgres: arbitrary process')}
        self.assertEqual(inventory.unknown_processes(processes,{1},1), [2])

    def test_worker_with_different_executable_is_denied(self):
        processes={1:(0,1,2,3,b'postgres'),2:(1,2,9,9,b'postgres: checkpointer')}
        self.assertEqual(inventory.unknown_processes(processes,{1},1), [2])

if __name__ == '__main__':
    unittest.main()
