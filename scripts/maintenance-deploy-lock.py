#!/usr/bin/env python3
"""Draft production host interlock. No release can run alongside an unfinished source maintenance journal."""
import fcntl
import json
import os
import re
import stat
import sys

ROOT = '/root/aureum-crm-maintenance'
LOCK = ROOT + '/host-deploy.lock'
JOURNAL = ROOT + '/journal'
FD = 9
SESSION = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{7,63}\.json\Z')
FREEZE_STATE = re.compile(r'([A-Za-z0-9][A-Za-z0-9_-]{7,63})\.(?:json|hba\.backup)\Z')
HEX40 = re.compile(r'[a-f0-9]{40}\Z')
HEX64 = re.compile(r'[a-f0-9]{64}\Z')


def require_directory(path, create=False):
    if create:
        try:
            os.mkdir(path, mode=0o700)
        except FileExistsError:
            pass
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    s = os.fstat(fd)
    if s.st_uid != 0 or s.st_mode & 0o022 or (path.startswith(ROOT) and stat.S_IMODE(s.st_mode) != 0o700):
        os.close(fd)
        raise ValueError('Unsafe maintenance directory')
    return fd


def verify_file(fd):
    s = os.fstat(fd)
    if not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or stat.S_IMODE(s.st_mode) != 0o600 or s.st_nlink != 1:
        raise ValueError('Unsafe maintenance file')
    return s


def guard_journals(fd):
    for name in os.listdir(fd):
        if not SESSION.fullmatch(name):
            continue
        j = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd)
        try:
            verify_file(j)
            raw = os.read(j,4097)
            item = json.loads(raw)
            if len(raw)>4096 or not isinstance(item,dict) or item.get('version')!=1 or item.get('session')+'.json' != name or not HEX40.fullmatch(item.get('release','')) or not HEX64.fullmatch(item.get('plan','')) or item.get('phase')!='COMPLETED':
                raise ValueError('Unfinished maintenance session; verified operator recovery required before any deploy')
        finally:
            os.close(j)


def guard_freeze_states(state_fd,journal_fd):
    for name in os.listdir(state_fd):
        match=FREEZE_STATE.fullmatch(name)
        if match and match[1]+'.json' not in os.listdir(journal_fd):
            raise ValueError('Orphaned HBA maintenance state; reviewed recovery required before any deploy')


def main():
    if os.geteuid()!=0 or not sys.platform.startswith('linux'):
        raise ValueError('Linux root required')
    os.umask(0o077)
    for p in ('/','/root'):
        os.close(require_directory(p))
    r = require_directory(ROOT, create=True)
    try:
        j = require_directory(JOURNAL, create=True)
        state = require_directory(ROOT+'/state', create=True)
        if sys.argv[1:] == ['--check']:
            current=verify_file(FD)
            actual=os.stat('host-deploy.lock',dir_fd=r,follow_symlinks=False)
            if (current.st_dev,current.st_ino)!=(actual.st_dev,actual.st_ino):
                raise ValueError('Incorrect inherited deployment lock')
            fcntl.flock(FD,fcntl.LOCK_EX|fcntl.LOCK_NB)
            guard_journals(j)
            guard_freeze_states(state,j)
            return
        if len(sys.argv)<4 or sys.argv[1]!='--exec':
            raise ValueError('Expected --exec COMMAND ARGS or --check')
        lock=os.open('host-deploy.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600,dir_fd=r)
        verify_file(lock)
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        guard_journals(j)
        guard_freeze_states(state,j)
        if lock!=FD:
            os.dup2(lock,FD,inheritable=True)
            os.close(lock)
        else:
            os.set_inheritable(FD,True)
        env=dict(os.environ,AUREUM_MAINTENANCE_LOCK_FD=str(FD))
        os.execvpe(sys.argv[2],sys.argv[2:],env)
    finally:
        os.close(r)


if __name__=='__main__':
    try:
        main()
    except (OSError,ValueError,TypeError,KeyError,json.JSONDecodeError) as exc:
        print('Deployment interlock refused: '+str(exc),file=sys.stderr)
        sys.exit(1)
