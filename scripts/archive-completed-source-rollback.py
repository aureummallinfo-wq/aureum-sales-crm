#!/usr/bin/env python3
"""Archive the exact stopped predecessor of a completed source-tag release.

Called only by an immutable migration-free release under the host deploy lock.
The protected completed source coordinator record is the authority for IDs.
No database, container removal, image deletion, restart-policy or start/stop action.
"""
import json
import os
import re
import stat
import subprocess
import sys

ROOT = '/root/aureum-crm-maintenance'
APP = 'aureum-sales-crm'
PREVIOUS = APP + '.previous'
PG = 'aureum-postgres'
PRIVATE = APP + '.source-private'
FINAL = APP + '.source-final'
REV = 'org.opencontainers.image.revision'
MARKER = 'org.aureum.freeze.production'
SESSION = 'org.aureum.freeze.session'
STAGE = 'org.aureum.freeze.stage'
H40 = re.compile(r'[0-9a-f]{40}\Z')
H64 = re.compile(r'[0-9a-f]{64}\Z')
IMAGE = re.compile(r'sha256:[0-9a-f]{64}\Z')
SESS = re.compile(r'release-([1-9][0-9]{0,19})-([0-9a-f]{12})\Z')
CLI = {'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
       'HOME': '/root', 'LANG': 'C.UTF-8', 'DOCKER_HOST': 'unix:///var/run/docker.sock'}
MOUNTS = {('bind', '/opt/aureum-sales-crm/android-releases', '/var/lib/aureum/releases/android'),
          ('bind', '/opt/aureum-sales-crm/data', '/data')}


def need(condition, message):
    if not condition:
        raise ValueError(message)


def fullmatch(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, 'Duplicate JSON key')
            result[key] = value
        return result
    result = json.loads(raw, object_pairs_hook=pairs)
    return result


def secure_directory(parent, name, private=True):
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        s = os.fstat(fd)
        need(s.st_uid == 0 and not s.st_mode & 0o022 and
             (not private or stat.S_IMODE(s.st_mode) == 0o700), 'Unsafe archival directory')
        return fd
    except BaseException:
        os.close(fd)
        raise


def secure_regular(s):
    need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1 and
         stat.S_IMODE(s.st_mode) == 0o600, 'Unsafe archival evidence or lock file')


def secure_read(fd, name, maximum):
    child = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    try:
        s = os.fstat(child)
        secure_regular(s)
        need(0 < s.st_size <= maximum, 'Archival evidence size is invalid')
        with os.fdopen(child, 'rb') as handle:
            child = -1
            raw = handle.read(maximum + 1)
        need(len(raw) == s.st_size, 'Archival evidence changed during read')
        result = strict_json(raw)
        need(isinstance(result, dict), 'Archival evidence is not an object')
        return result
    finally:
        if child >= 0:
            os.close(child)


def private_write(fd, name, evidence):
    child = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
    try:
        secure_regular(os.fstat(child))
        data = (json.dumps(evidence, sort_keys=True) + '\n').encode('utf8')
        while data:
            count = os.write(child, data)
            need(count > 0, 'Archival evidence write failed')
            data = data[count:]
        os.fsync(child)
    finally:
        os.close(child)
    os.fsync(fd)


def command(binary, args, timeout=20):
    result = subprocess.run([binary, *args], env=CLI, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False)
    need(result.returncode == 0 and len(result.stdout) <= 8 * 1024 * 1024,
         'Docker metadata or readiness command failed')
    return result.stdout


def docker(args):
    return command('docker', args)


def inspect(d, kind, name):
    items = strict_json(d([kind, 'inspect', name]))
    need(isinstance(items, list) and len(items) == 1 and isinstance(items[0], dict), 'Invalid Docker inspection')
    return items[0]


def named(d, name):
    ids = d(['ps', '-aq', '--no-trunc', '--filter', 'name=^/' + name.replace('.', r'\.') + '$']).decode('ascii').splitlines()
    need(len(ids) <= 1 and all(fullmatch(H64, item) for item in ids), 'Invalid Docker name identity')
    return ids[0] if ids else None


def state(container, running):
    s = container['State']
    pid = s.get('Pid')
    return (s.get('Running') is running and s.get('Paused') is False and s.get('Restarting') is False
            and s.get('Dead') is False and type(pid) is int and (pid > 0 if running else pid == 0)
            and s.get('Status') == ('running' if running else 'exited'))


def app_config(container):
    h = container['HostConfig']
    cmd = container['Config']['Cmd']
    mounts = container['Mounts']
    specs = h['Mounts']
    need(h.get('NetworkMode') == 'host' and h.get('Binds') is None and
         h.get('RestartPolicy') == {'Name': 'unless-stopped', 'MaximumRetryCount': 0}, 'Unsupported app runtime')
    need(isinstance(cmd, list) and 2 <= len(cmd) <= 64 and cmd[:2] == ['node', 'backend/crm-api-server.js']
         and all(value == '' for value in cmd[2:]), 'Unsupported app command')
    need(isinstance(mounts, list) and len(mounts) == 2 and
         {(m['Type'], m['Source'], m['Destination']) for m in mounts} == MOUNTS and
         all(m.get('RW') is True for m in mounts), 'Unsupported app mounts')
    need(isinstance(specs, list) and len(specs) == 2 and
         {(m['Type'], m['Source'], m['Target']) for m in specs} == MOUNTS and
         all(set(m) == {'Type', 'Source', 'Target'} for m in specs), 'Unsupported app mount specifications')


def source_session(live):
    labels = live['Config']['Labels']
    session = labels.get(SESSION)
    need(labels.get(MARKER) == 'source-tag-maintenance' and labels.get(STAGE) == 'final'
         and fullmatch(SESS, session), 'Live CRM is not a completed source-final container')
    return session


def validate(d, coordinator, journal, session, live_id, previous_id, previous_name=PREVIOUS):
    """Validate exact live/source/previous/DB provenance without mutation."""
    match = SESS.fullmatch(session)
    source_sha = coordinator.get('releaseSha')
    old_sha = coordinator.get('oldReleaseSha')
    image_id = coordinator.get('imageId')
    old_image_id = coordinator.get('oldImageId')
    pg_id = coordinator.get('pgId')
    plan = coordinator.get('planDigest')
    need(match and fullmatch(H40, source_sha) and fullmatch(H40, old_sha) and source_sha != old_sha and
         match.group(2) == source_sha[:12] and coordinator.get('runId') == match.group(1) and
         coordinator.get('ack') == 'PRODUCTION_SOURCE_TAG_MAINTENANCE' and coordinator.get('session') == session and
         coordinator.get('appName') == APP and coordinator.get('pgName') == PG and coordinator.get('appId') == previous_id and
         fullmatch(IMAGE, image_id) and fullmatch(IMAGE, old_image_id) and image_id != old_image_id and
         fullmatch(H64, pg_id) and len({live_id, previous_id, pg_id}) == 3 and fullmatch(H64, plan) and
         coordinator.get('sessionDir') == ROOT + '/' + session and coordinator.get('journalDir') == ROOT + '/journal',
         'Completed source coordinator identity mismatch')
    need(type(journal.get('version')) is int and
         journal == {'version': 1, 'session': session, 'release': source_sha, 'plan': plan, 'phase': 'COMPLETED'},
         'Source maintenance journal is not the matching completed record')
    live = inspect(d, 'container', APP)
    previous = inspect(d, 'container', previous_id)
    pg = inspect(d, 'container', PG)
    need(live['Id'] == live_id and live['Name'] == '/' + APP and live['Image'] == image_id and state(live, True) and
         named(d, APP) == live_id and source_session(live) == session, 'Unexpected live CRM identity or state')
    need(previous['Id'] == previous_id and previous['Name'] == '/' + previous_name and
         previous['Image'] == old_image_id and state(previous, False) and named(d, previous_name) == previous_id,
         'Unexpected predecessor identity or state')
    need(pg['Id'] == pg_id and pg['Name'] == '/' + PG and state(pg, True) and
         pg['HostConfig']['NetworkMode'] == 'aureum-db', 'Unexpected PostgreSQL identity or state')
    app_config(live)
    app_config(previous)
    live_image = inspect(d, 'image', image_id)
    previous_image = inspect(d, 'image', old_image_id)
    live_labels = live_image['Config']['Labels']
    old_labels = previous_image['Config']['Labels']
    need(live_image['Id'] == image_id and previous_image['Id'] == old_image_id and
         live_labels.get(REV) == source_sha and old_labels.get(REV) == old_sha and
         previous['Config']['Labels'].get(REV) == old_sha and
         not {MARKER, SESSION, STAGE}.intersection(live_labels) and
         live['Config']['Labels'] == {**live_labels, MARKER: 'source-tag-maintenance', SESSION: session, STAGE: 'final'},
         'Source-final or predecessor image revision mismatch')
    need(not named(d, FINAL), 'Unexpected source-final duplicate')
    private_id = named(d, PRIVATE)
    if private_id:
        private = inspect(d, 'container', private_id)
        need(private_id not in {live_id, previous_id, pg_id} and private['Id'] == private_id and
             private['Name'] == '/' + PRIVATE and private['Image'] == image_id and state(private, False) and
             private['Config']['Labels'] == {**live_labels, MARKER: 'source-tag-maintenance', SESSION: session, STAGE: 'private'} and
             private['HostConfig']['RestartPolicy'] == {'Name': 'no', 'MaximumRetryCount': 0} and
             private['HostConfig']['NetworkMode'] == 'container:' + pg_id, 'Unexpected source-private identity or state')
    # A deliberately removed, stopped private candidate is harmless. Reject
    # any other running container that carries the completed source session.
    running = d(['ps', '-q', '--no-trunc', '--filter', 'label=' + SESSION + '=' + session]).decode('ascii').splitlines()
    need(running == [live_id], 'Unexpected concurrently running source session container')
    return {'containerId': previous_id, 'imageId': old_image_id, 'revision': old_sha, 'liveId': live_id,
            'liveImageId': image_id, 'liveRevision': source_sha, 'sourceSession': session, 'from': PREVIOUS,
            'to': PREVIOUS + '.archive-' + previous_id[:12]}


def archive(d, read_verified, write_verified, health, release, do_archive):
    evidence = read_verified(PREVIOUS)
    need(not named(d, evidence['to']), 'Predecessor archive name is occupied')
    health()
    if not do_archive:
        return evidence
    evidence = {**evidence, 'nextRelease': release}
    prefix = 'post-source-previous-archive-' + release
    write_verified(prefix + '.intent.json', {**evidence, 'phase': 'ARCHIVE_INTENT'})
    # Re-read all exact provenance and identities after durable intent, before rename.
    need(read_verified(PREVIOUS) == {k: v for k, v in evidence.items() if k != 'nextRelease'} and
         not named(d, evidence['to']), 'Archival identity changed after intent')
    health()
    d(['rename', evidence['containerId'], evidence['to']])
    need(not named(d, PREVIOUS) and named(d, evidence['to']) == evidence['containerId'], 'Archival names not verified')
    need(read_verified(evidence['to']) == {k: v for k, v in evidence.items() if k != 'nextRelease'},
         'Archived predecessor state not verified')
    health()
    write_verified(prefix + '.evidence.json', {**evidence, 'phase': 'ARCHIVED'})
    return evidence


def main():
    need(sys.platform.startswith('linux') and os.geteuid() == 0 and len(sys.argv) == 5 and
         sys.argv[1] in ('--check', '--archive') and os.environ.get('AUREUM_MAINTENANCE_LOCK_FD') == '9',
         'Linux root, explicit archive mode and the inherited host deployment lock are required')
    mode, release, live_id, previous_id = sys.argv[1:]
    need(os.environ.get('AUREUM_MIGRATION_MODE', 'require-current') == 'require-current' and
         os.environ.get('AUREUM_SOURCE_BACKFILL_MODE', 'off') == 'off' and
         (mode != '--archive' or os.environ.get('AUREUM_PREFLIGHT_ONLY', '0') != '1'),
         'Only migration-free ordinary cutover may archive a predecessor')
    import fcntl
    need(fullmatch(H40, release) and fullmatch(H64, live_id) and fullmatch(H64, previous_id) and live_id != previous_id,
         'Full release and distinct container identities are required')
    fds = []
    try:
        fds.append(secure_directory(None, '/', private=False))
        fds.append(secure_directory(fds[-1], 'root', private=False))
        fds.append(secure_directory(fds[-1], 'aureum-crm-maintenance'))
        root_fd = fds[-1]
        lock = os.fstat(9)
        secure_regular(lock)
        actual = os.stat('host-deploy.lock', dir_fd=root_fd, follow_symlinks=False)
        need((lock.st_dev, lock.st_ino) == (actual.st_dev, actual.st_ino), 'Incorrect inherited host deployment lock')
        fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
        session = source_session(inspect(docker, 'container', APP))
        fds.append(secure_directory(root_fd, 'journal'))
        journal_fd = fds[-1]
        fds.append(secure_directory(root_fd, session))
        session_fd = fds[-1]

        def read_verified(name):
            c = secure_read(session_fd, 'coordinator.json', 32768)
            j = secure_read(journal_fd, session + '.json', 4096)
            need(c.get('releaseSha') != release and c.get('oldReleaseSha') != release, 'Next release is not distinct')
            return validate(docker, c, j, session, live_id, previous_id, name)

        def health():
            command('curl', ['--fail', '--silent', '--show-error', '--max-time', '3', '--noproxy', '*',
                             'http://127.0.0.1:4173/api/health/ready'], timeout=5)

        result = archive(docker, read_verified, lambda n, e: private_write(session_fd, n, e), health,
                         release, mode == '--archive')
        print('Verified completed source predecessor' if mode == '--check' else
              'Completed source predecessor preserved: ' + result['to'])
    finally:
        for fd in reversed(fds):
            os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.SubprocessError, UnicodeError):
        # Do not emit Docker inspect data, environment values or file contents.
        print('Completed source predecessor archive guard refused; live CRM was not stopped.', file=sys.stderr)
        sys.exit(1)
