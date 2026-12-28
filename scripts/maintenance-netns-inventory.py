#!/usr/bin/env python3
"""Fail-closed point-in-time inventory for a PostgreSQL network namespace.

This is a read-only aid, not a lock. Root or a Docker administrator can start a
new writer immediately after any scan; operators must control privileged access
throughout the window and repeat the scan before every state-changing step.
"""
import argparse
import json
import os
import re
import subprocess
import sys


def docker_identity(name):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*', name):
        raise ValueError('Unsafe container name')
    output = subprocess.check_output(
        ['docker', 'inspect', '--format', '{{.Id}} {{.State.Pid}} {{.State.Running}}', name],
        text=True, stderr=subprocess.DEVNULL, timeout=10).strip().split()
    if len(output) != 3 or not re.fullmatch(r'[0-9a-f]{64}', output[0]) or not output[1].isdigit() or output[2] != 'true':
        raise ValueError('Container identity could not be verified: ' + name)
    pid = int(output[1])
    if pid < 1:
        raise ValueError('Container has no live init process: ' + name)
    return output[0], pid


def read_process(pid):
    base = '/proc/' + str(pid)
    namespace = os.readlink(base + '/ns/net')
    with open(base + '/stat', encoding='ascii') as handle:
        stat = handle.read()
    right = stat.rfind(')')
    if right < 0 or not stat[:stat.find(' ')].isdigit():
        raise ValueError('Malformed process record')
    fields = stat[right + 2:].split()
    if len(fields) < 20:
        raise ValueError('Incomplete process record')
    return namespace, int(fields[1]), int(fields[19])


def snapshot(target_namespace):
    result = {}
    for entry in os.scandir('/proc'):
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        try:
            namespace, parent, started = read_process(pid)
        except FileNotFoundError:
            # A process can exit while /proc is being enumerated. A second
            # complete scan is required below to detect changes in the target.
            continue
        except (OSError, ValueError) as error:
            raise RuntimeError('Cannot verify process namespace') from error
        if namespace == target_namespace:
            try:
                executable = os.stat('/proc/' + str(pid) + '/exe')
            except OSError as error:
                raise RuntimeError('Cannot verify namespace process executable') from error
            try:
                if read_process(pid) != (namespace, parent, started):
                    raise RuntimeError('Process identity changed during inventory')
            except (OSError, ValueError) as error:
                raise RuntimeError('Cannot reverify namespace process identity') from error
            try:
                with open('/proc/' + str(pid) + '/cmdline', 'rb') as handle:
                    title = handle.read(4097)
                if len(title) > 4096 or not title:
                    raise RuntimeError('Cannot verify namespace process command')
                if read_process(pid) != (namespace, parent, started):
                    raise RuntimeError('Process identity changed while reading command')
            except OSError as error:
                raise RuntimeError('Cannot verify namespace process command') from error
            result[pid] = (parent, started, executable.st_dev, executable.st_ino, title.rstrip(b'\x00 '))
    return result


def unknown_processes(processes, roots, postgres_pid):
    # This is intentionally limited to the idle built-in PostgreSQL 16
    # workers. A client backend or any unfamiliar worker fails closed.
    allowed_workers = {
        b'postgres: checkpointer',
        b'postgres: background writer',
        b'postgres: walwriter',
        b'postgres: autovacuum launcher',
        b'postgres: logical replication launcher',
    }
    unknown = []
    for pid in processes:
        current = pid
        seen = set()
        while current in processes and current not in roots and current not in seen:
            seen.add(current)
            current = processes[current][0]
        if current not in roots:
            unknown.append(pid)
        elif pid == current:
            continue
        elif current != postgres_pid:
            # Never authorize maintenance subprocesses by ancestry. Even
            # same-inode executables can be different BusyBox applets.
            unknown.append(pid)
        elif (processes[pid][2:4] != processes[postgres_pid][2:4] or
              processes[pid][4] not in allowed_workers):
            unknown.append(pid)
    return sorted(unknown)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--postgres-container', required=True)
    parser.add_argument('--allow-container', action='append', default=[])
    args = parser.parse_args()
    if not hasattr(os, 'geteuid') or os.geteuid() != 0 or not os.path.isdir('/proc/self/ns'):
        raise RuntimeError('A Linux root process with /proc is required')
    names = [args.postgres_container] + args.allow_container
    if len(names) != len(set(names)):
        raise ValueError('Container names must be unique')
    identities = {name: docker_identity(name) for name in names}
    if len({value[0] for value in identities.values()}) != len(names):
        raise ValueError('Container identities must be unique')
    postgres_pid = identities[args.postgres_container][1]
    target = read_process(postgres_pid)[0]
    if target == os.readlink('/proc/self/ns/net'):
        raise RuntimeError('PostgreSQL shares the operator host network namespace')
    roots = {identity[1] for identity in identities.values()}
    if len(roots) != len(names):
        raise RuntimeError('Container init PIDs are not unique')
    first = snapshot(target)
    second = snapshot(target)
    if first != second or not roots.issubset(first):
        raise RuntimeError('Namespace changed during inventory; retry from a safe state')
    if {name: docker_identity(name) for name in names} != identities:
        raise RuntimeError('Container identity changed during inventory')
    unknown = unknown_processes(second, roots, postgres_pid)
    if unknown:
        raise RuntimeError('Unexpected process IDs in PostgreSQL network namespace: ' + ','.join(map(str, unknown)))
    print(json.dumps({'ok': True, 'process_count': len(second), 'approved_container_count': len(names),
                      'warning': 'Point-in-time inventory only; privileged writers must remain controlled.'}))


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        print('Namespace inventory failed: ' + str(exc), file=sys.stderr)
        sys.exit(1)
