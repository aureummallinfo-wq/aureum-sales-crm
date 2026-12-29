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
IMAGE_ID = re.compile(r'sha256:[a-f0-9]{64}\Z')
SOURCE_SESSION = re.compile(r'release-[1-9][0-9]{0,19}-[a-f0-9]{12}\Z')
SOURCE_PRODUCTION = 'org.aureum.freeze.production'
SOURCE_SESSION_LABEL = 'org.aureum.freeze.session'
SOURCE_STAGE = 'org.aureum.freeze.stage'
SOURCE_MARKERS = {SOURCE_PRODUCTION, SOURCE_SESSION_LABEL, SOURCE_STAGE}
REVISION = 'org.opencontainers.image.revision'
POST_SOURCE_ARCHIVE_PREFIX = 'post-source-previous-archive-'
POST_SOURCE_ARCHIVE_FILE = re.compile(r'post-source-previous-archive-([a-f0-9]{40})\.(intent|evidence)\.json\Z')
POST_SOURCE_ARCHIVE_FIELDS = {'containerId', 'imageId', 'revision', 'liveId', 'liveImageId', 'liveRevision',
                              'sourceSession', 'from', 'to', 'nextRelease', 'phase'}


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
    completed_source = {}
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
            if SOURCE_SESSION.fullmatch(item['session']):
                if not item['session'].endswith('-' + item['release'][:12]):
                    raise ValueError('Completed source journal session/release mismatch')
                completed_source[item['session']] = item
        finally:
            os.close(j)
    return completed_source


def guard_freeze_states(state_fd,journal_fd):
    for name in os.listdir(state_fd):
        match=FREEZE_STATE.fullmatch(name)
        if match and match[1]+'.json' not in os.listdir(journal_fd):
            raise ValueError('Orphaned HBA maintenance state; reviewed recovery required before any deploy')


def strict_json(data):
    def unique_pairs(pairs):
        out = {}
        for key, value in pairs:
            if key in out:
                raise ValueError('Duplicate JSON evidence key')
            out[key] = value
        return out
    return json.loads(data, object_pairs_hook=unique_pairs)


def read_protected_json(directory_fd, name, max_bytes):
    file_fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    try:
        metadata = verify_file(file_fd)
        if not 0 < metadata.st_size <= max_bytes:
            raise ValueError('Invalid source maintenance evidence size')
        with os.fdopen(os.dup(file_fd), 'rb') as source:
            data = source.read(max_bytes + 1)
        if len(data) != metadata.st_size:
            raise ValueError('Source maintenance evidence changed during read')
        return strict_json(data)
    finally:
        os.close(file_fd)


def validate_archive_pair(session, source_revision, next_release, intent, evidence):
    if (not isinstance(intent, dict) or not isinstance(evidence, dict)
            or set(intent) != POST_SOURCE_ARCHIVE_FIELDS or set(evidence) != POST_SOURCE_ARCHIVE_FIELDS
            or not all(isinstance(value, str) for value in intent.values())
            or not all(isinstance(value, str) for value in evidence.values())
            or intent.get('phase') != 'ARCHIVE_INTENT' or evidence.get('phase') != 'ARCHIVED'
            or {key: value for key, value in intent.items() if key != 'phase'} !=
               {key: value for key, value in evidence.items() if key != 'phase'}):
        raise ValueError('Unmatched post-source predecessor archive intent/evidence')
    if (not HEX64.fullmatch(intent['containerId']) or not HEX64.fullmatch(intent['liveId'])
            or intent['containerId'] == intent['liveId']
            or not IMAGE_ID.fullmatch(intent['imageId']) or not IMAGE_ID.fullmatch(intent['liveImageId'])
            or intent['imageId'] == intent['liveImageId']
            or not HEX40.fullmatch(intent['revision']) or intent['revision'] == source_revision
            or intent['liveRevision'] != source_revision or intent['sourceSession'] != session
            or intent['from'] != 'aureum-sales-crm.previous'
            or intent['to'] != 'aureum-sales-crm.previous.archive-' + intent['containerId'][:12]
            or intent['nextRelease'] != next_release or next_release in (source_revision, intent['revision'])):
        raise ValueError('Invalid post-source predecessor archive identity')


def check_archive_pairs(names, session, source_revision, read_evidence):
    pairs = {}
    for name in names:
        if not name.startswith(POST_SOURCE_ARCHIVE_PREFIX):
            continue
        match = POST_SOURCE_ARCHIVE_FILE.fullmatch(name)
        if not match:
            raise ValueError('Malformed post-source predecessor archive filename')
        release, kind = match.groups()
        pair = pairs.setdefault(release, {})
        if kind in pair:
            raise ValueError('Duplicate post-source predecessor archive evidence')
        pair[kind] = name
    for release, pair in pairs.items():
        if set(pair) != {'intent', 'evidence'}:
            raise ValueError('Incomplete post-source predecessor archive; verified operator recovery required')
        validate_archive_pair(session, source_revision, release,
                              read_evidence(pair['intent']), read_evidence(pair['evidence']))


def guard_archive_pairs(root_fd, completed_source):
    for session, journal in completed_source.items():
        session_fd = os.open(session, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        try:
            metadata = os.fstat(session_fd)
            if metadata.st_uid != 0 or stat.S_IMODE(metadata.st_mode) != 0o700:
                raise ValueError('Unsafe completed source maintenance session directory')
            check_archive_pairs(os.listdir(session_fd), session, journal['release'],
                                lambda name: read_protected_json(session_fd, name, 8192))
        finally:
            os.close(session_fd)


def validate_completed_source_labels(container, image_id, labels, image_labels, evidence):
    """Accept only the exact completed source final container label delta."""
    if container != 'aureum-sales-crm' or not IMAGE_ID.fullmatch(image_id):
        raise ValueError('Unexpected source release container identity')
    if not all(isinstance(item, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in item.items()) for item in (labels, image_labels)):
        raise ValueError('Invalid Docker image/container labels')
    revision = image_labels.get(REVISION, '')
    session = labels.get(SOURCE_SESSION_LABEL, '')
    if (not HEX40.fullmatch(revision) or not SOURCE_SESSION.fullmatch(session)
            or not session.endswith('-' + revision[:12])
            or labels.get(SOURCE_PRODUCTION) != 'source-tag-maintenance'
            or labels.get(SOURCE_STAGE) != 'final'
            or SOURCE_MARKERS & image_labels.keys()
            or {key: value for key, value in labels.items() if key not in SOURCE_MARKERS} != image_labels):
        raise ValueError('Unreviewed source release label override')

    journal, coordinator = evidence(session)
    if not isinstance(journal, dict) or not isinstance(coordinator, dict):
        raise ValueError('Invalid source maintenance evidence')
    plan = journal.get('plan')
    if (journal.get('version') != 1 or journal.get('session') != session
            or journal.get('release') != revision or journal.get('phase') != 'COMPLETED'
            or not isinstance(plan, str) or not HEX64.fullmatch(plan)
            or coordinator.get('ack') != 'PRODUCTION_SOURCE_TAG_MAINTENANCE'
            or coordinator.get('session') != session or coordinator.get('releaseSha') != revision
            or coordinator.get('imageId') != image_id or coordinator.get('planDigest') != plan
            or coordinator.get('appName') != container
            or coordinator.get('sessionDir') != ROOT + '/' + session
            or coordinator.get('journalDir') != JOURNAL):
        raise ValueError('Source release labels do not match completed maintenance evidence')


def check_completed_source_labels(journal_fd, container, image_id):
    def read_evidence(session):
        journal = read_protected_json(journal_fd, session + '.json', 4096)
        session_fd = require_directory(ROOT + '/' + session)
        try:
            coordinator = read_protected_json(session_fd, 'coordinator.json', 32768)
        finally:
            os.close(session_fd)
        return journal, coordinator

    # Docker inspect emits one compact JSON object per line. Do not print or
    # expose the inspected label contents or accept oversized/extra input.
    values = []
    for _ in range(2):
        line = sys.stdin.buffer.readline(65537)
        if not line.endswith(b'\n') or len(line) > 65536:
            raise ValueError('Invalid Docker label input')
        values.append(json.loads(line))
    if sys.stdin.buffer.read(1):
        raise ValueError('Unexpected Docker label input')
    validate_completed_source_labels(container, image_id, values[0], values[1], read_evidence)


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
        check_labels = len(sys.argv) == 4 and sys.argv[1] == '--check-source-labels'
        if sys.argv[1:] == ['--check'] or check_labels:
            current=verify_file(FD)
            actual=os.stat('host-deploy.lock',dir_fd=r,follow_symlinks=False)
            if (current.st_dev,current.st_ino)!=(actual.st_dev,actual.st_ino):
                raise ValueError('Incorrect inherited deployment lock')
            fcntl.flock(FD,fcntl.LOCK_EX|fcntl.LOCK_NB)
            guard_archive_pairs(r, guard_journals(j))
            guard_freeze_states(state,j)
            if check_labels:
                check_completed_source_labels(j, sys.argv[2], sys.argv[3])
            return
        if len(sys.argv)<4 or sys.argv[1]!='--exec':
            raise ValueError('Expected --exec COMMAND ARGS, --check, or --check-source-labels CONTAINER IMAGE_ID')
        lock=os.open('host-deploy.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600,dir_fd=r)
        verify_file(lock)
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        guard_archive_pairs(r, guard_journals(j))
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
