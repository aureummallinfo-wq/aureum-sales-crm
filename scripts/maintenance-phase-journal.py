#!/usr/bin/env python3
"""Durable, conservative phase journal; this tool does not perform recovery."""
import argparse
import json
import os
import re
import stat
import sys

PHASES = ('PREPARED', 'FREEZE_INTENT', 'FROZEN', 'WRITE_INTENT', 'MUTATION_STARTED',
          'MIGRATED', 'BACKFILLED', 'PRIVATE_READY', 'HBA_RESTORE_INTENT',
          'NETWORK_RESTORED', 'LIVE_READY', 'COMPLETED')
SESSION_RE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{7,63}\Z')
HEX40 = re.compile(r'[a-f0-9]{40}\Z')
HEX64 = re.compile(r'[a-f0-9]{64}\Z')


def recovery_for(phase):
    if phase not in PHASES:
        raise ValueError('Unknown journal phase')
    if PHASES.index(phase) >= PHASES.index('WRITE_INTENT'):
        return 'FORWARD_ONLY'
    if phase in ('FREEZE_INTENT', 'FROZEN'):
        return 'VERIFY_AND_RESTORE_ACCESS_BEFORE_RESTART'
    return 'NO_DATABASE_WRITE_RECORDED'


def validate_record(record):
    required = {'version', 'session', 'release', 'plan', 'phase'}
    if not isinstance(record, dict) or set(record) != required or record['version'] != 1:
        raise ValueError('Invalid journal record')
    if not SESSION_RE.fullmatch(str(record['session'])) or not HEX40.fullmatch(str(record['release'])) or not HEX64.fullmatch(str(record['plan'])):
        raise ValueError('Invalid journal identifiers')
    recovery_for(record['phase'])
    return record


def next_record(record, previous, following):
    validate_record(record)
    if record['phase'] != previous or previous not in PHASES or following not in PHASES:
        raise ValueError('Journal phase mismatch')
    if PHASES.index(following) != PHASES.index(previous) + 1:
        raise ValueError('Journal must advance one phase at a time')
    return {**record, 'phase': following}


def require_secure_regular(fd):
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1:
        raise ValueError('Journal file must be root-owned, regular, single-link and mode 0600')


def directory_fd(path):
    if not os.path.isabs(path) or os.path.normpath(path) != path or path == '/':
        raise ValueError('Journal directory must be a normalized absolute path')
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for name in path.strip('/').split('/'):
            child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
            info = os.fstat(fd)
            if info.st_uid != 0 or info.st_mode & 0o022:
                raise ValueError('Every journal directory must be root-owned and not group/world writable')
        if stat.S_IMODE(os.fstat(fd).st_mode) != 0o700:
            raise ValueError('Journal directory must have mode 0700')
        return fd
    except BaseException:
        os.close(fd)
        raise


def read_record(dirfd, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=dirfd)
    try:
        require_secure_regular(fd)
        with os.fdopen(fd, 'r', encoding='utf8') as handle:
            fd = -1
            text = handle.read(4097)
        if len(text) > 4096:
            raise ValueError('Journal record is oversized')
        return validate_record(json.loads(text))
    finally:
        if fd >= 0:
            os.close(fd)


def write_all(fd, content):
    data = content.encode('utf8')
    while data:
        written = os.write(fd, data)
        if written <= 0:
            raise OSError('Journal write did not progress')
        data = data[written:]
    os.fsync(fd)


def main():
    import fcntl
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('init', 'advance', 'status'))
    parser.add_argument('--directory', required=True)
    parser.add_argument('--session', required=True)
    parser.add_argument('--release', required=True)
    parser.add_argument('--plan', required=True)
    parser.add_argument('--from-phase')
    parser.add_argument('--to-phase')
    args = parser.parse_args()
    if not hasattr(os, 'geteuid') or os.geteuid() != 0 or not SESSION_RE.fullmatch(args.session) or not HEX40.fullmatch(args.release) or not HEX64.fullmatch(args.plan):
        raise ValueError('Linux root and valid session, release and plan identifiers are required')
    dirfd = directory_fd(args.directory)
    name = args.session + '.json'
    lockname = args.session + '.lock'
    lock = None
    try:
        lock = os.open(lockname, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600, dir_fd=dirfd)
        require_secure_regular(lock)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action == 'init':
            record = validate_record({'version': 1, 'session': args.session, 'release': args.release, 'plan': args.plan, 'phase': 'PREPARED'})
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dirfd)
            try:
                require_secure_regular(fd)
                write_all(fd, json.dumps(record, sort_keys=True) + '\n')
            finally:
                os.close(fd)
            os.fsync(dirfd)
        else:
            record = read_record(dirfd, name)
            if (record['session'], record['release'], record['plan']) != (args.session, args.release, args.plan):
                raise ValueError('Journal identity does not match requested release and plan')
            if args.action == 'advance':
                updated = next_record(record, args.from_phase, args.to_phase)
                tmpname = '.' + args.session + '.' + os.urandom(16).hex() + '.tmp'
                fd = os.open(tmpname, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dirfd)
                try:
                    require_secure_regular(fd)
                    write_all(fd, json.dumps(updated, sort_keys=True) + '\n')
                finally:
                    os.close(fd)
                # Rename is atomic in the verified directory. A crash before
                # this point leaves the prior phase and a harmless private temp.
                os.replace(tmpname, name, src_dir_fd=dirfd, dst_dir_fd=dirfd)
                os.fsync(dirfd)
                record = updated
        print(json.dumps({'phase': record['phase'], 'recovery': recovery_for(record['phase'])}))
    finally:
        if lock is not None:
            os.close(lock)
        os.close(dirfd)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print('Maintenance journal failed: ' + str(exc), file=sys.stderr)
        sys.exit(1)
