#!/usr/bin/env python3
"""Scoped PostgreSQL network freeze for an explicitly reviewed maintenance run.

Linux/root and a local Docker PostgreSQL instance only. This file is deliberately
not integrated into the production release workflow. It never adds an allow rule.
The caller must separately control privileged local/loopback clients, background
workers, and external side effects. See the companion tests and README.
"""
from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
import re
import stat
import subprocess
import tempfile
import time
from pathlib import Path

try:
    import fcntl
except ImportError:  # Pure rendering helpers remain testable on Windows.
    fcntl = None

IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,62}$")
SESSION = re.compile(r"^[a-z0-9][a-z0-9_-]{7,63}$")
BEGIN = b"# BEGIN AUREUM SCOPED NETWORK FREEZE "
END = b"# END AUREUM SCOPED NETWORK FREEZE "


class FreezeError(RuntimeError):
    pass


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def checked_identifier(value: str) -> str:
    if not IDENT.fullmatch(value):
        raise FreezeError("Database and role names must be simple PostgreSQL identifiers")
    return value


def non_loopback_networks() -> list[str]:
    """Cover every address except the two exact DB-namespace loopback addresses."""
    v4 = list(ipaddress.ip_network("0.0.0.0/0").address_exclude(ipaddress.ip_network("127.0.0.1/32")))
    v6 = list(ipaddress.ip_network("::/0").address_exclude(ipaddress.ip_network("::1/128")))
    return [str(n) for n in v4 + v6]


def render_freeze(original: bytes, database: str, session: str, scope: str = "database") -> bytes:
    checked_identifier(database)
    if not SESSION.fullmatch(session):
        raise FreezeError("Invalid maintenance session identifier")
    if BEGIN in original or END in original:
        raise FreezeError("An Aureum network freeze is already present")
    # A restore of the main file alone would not preserve effective access if an
    # included file changed. Refuse include directives until an include-aware
    # inventory and restore protocol is implemented.
    if re.search(rb"(?im)^[ \t]*include(?:_if_exists|_dir)?(?:[ \t]|$)", original):
        raise FreezeError("HBA include directives require separate inventory and review")
    if scope not in ("database", "cluster"):
        raise FreezeError("Unsupported freeze scope")
    # Double quotes ensure a database literally named 'all' is not a keyword.
    marker = session.encode("ascii")
    rules = [BEGIN + marker + b"\n"]
    for network in non_loopback_networks():
        target = f'"{database}"' if scope == "database" else "all"
        rules.append(f'host {target} all {network} reject\n'.encode("ascii"))
        # The HBA 'all' database selector intentionally does not match physical
        # replication connections; cover those separately in cluster mode.
        if scope == "cluster":
            rules.append(f'host replication all {network} reject\n'.encode("ascii"))
    rules.append(END + marker + b"\n")
    return b"".join(rules) + original


def run(args: list[str]) -> str:
    result = subprocess.run(args, text=True, capture_output=True, check=False, timeout=30)
    if result.returncode:
        # Avoid leaking command parameters, connection strings or user data.
        raise FreezeError(f"Maintenance command failed (exit {result.returncode})")
    return result.stdout.strip()


def sql(config: dict, command: str, database: str | None = None) -> str:
    return run(["docker", "exec", config["container"], "psql", "-X", "-q", "-A", "-t",
                "-v", "ON_ERROR_STOP=1", "-U", config["role"], "-d", database or config["database"], "-c", command])


def check_no_symlinks(path: Path) -> None:
    for item in [path, *path.parents]:
        if item.exists() and item.is_symlink():
            raise FreezeError("Symlinks in maintenance paths are forbidden")


def secure_dir(path: Path, owner: int | None = None) -> os.stat_result:
    check_no_symlinks(path)
    info = path.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_mode & 0o022:
        raise FreezeError("Maintenance directory must not be group/world writable")
    if owner is not None and info.st_uid != owner:
        raise FreezeError("Maintenance directory has unexpected ownership")
    return info


def secure_file(path: Path, expected_owner: int) -> os.stat_result:
    check_no_symlinks(path)
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != expected_owner or info.st_mode & 0o022:
        raise FreezeError("HBA file must be a singly-linked, trusted-owner regular file without group/world writes")
    return info


def assert_inventory(config: dict, actual: list[str]) -> None:
    if config["scope"] == "cluster" and actual != config["approved_databases"]:
        raise FreezeError("Connectable database inventory differs from the explicitly reviewed inventory")


def write_exclusive(path: Path, data: bytes) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, 0o600)
    with os.fdopen(fd, "wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def fsync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_replace(path: Path, content: bytes, file_info: dict) -> None:
    # Check immediately before replacement to avoid overwriting an outside edit.
    current = secure_file(path, file_info["uid"])
    if stat.S_IMODE(current.st_mode) != file_info["mode"] or current.st_gid != file_info["gid"]:
        raise FreezeError("HBA ownership or mode changed during maintenance")
    if digest(path.read_bytes()) != file_info["expected_hash"]:
        raise FreezeError("HBA changed during maintenance; refusing to overwrite it")
    fd, tmp = tempfile.mkstemp(prefix=".aureum-hba-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            os.fchown(out.fileno(), file_info["uid"], file_info["gid"])
            os.fchmod(out.fileno(), file_info["mode"])
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, path)
        fsync_dir(path.parent)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def validate_target(config: dict, allow_hba_errors: bool = False, allow_inventory_drift: bool = False) -> tuple[Path, os.stat_result]:
    if os.name != "posix" or not hasattr(os, "geteuid") or os.geteuid() != 0 or fcntl is None:
        raise FreezeError("This controller requires Linux root")
    for key in ("database", "role"):
        checked_identifier(config[key])
    if not SESSION.fullmatch(config["session"]):
        raise FreezeError("Invalid maintenance session identifier")
    data_dir = Path(config["data_dir"]).absolute()
    state_dir = Path(config["state_dir"]).absolute()
    data_info = secure_dir(data_dir)
    state_info = secure_dir(state_dir, 0)
    if stat.S_IMODE(state_info.st_mode) != 0o700:
        raise FreezeError("State directory must be root-owned mode 0700")
    hba = data_dir / "pg_hba.conf"
    file_info = secure_file(hba, data_info.st_uid)
    inspection = json.loads(run(["docker", "inspect", config["container"]]))
    if len(inspection) != 1 or not inspection[0]["State"]["Running"]:
        raise FreezeError("The exact PostgreSQL container is not running")
    mounts = [m for m in inspection[0]["Mounts"] if m.get("Type") == "bind" and
              m.get("Source") == str(data_dir) and m.get("RW") is True]
    if len(mounts) != 1:
        raise FreezeError("PostgreSQL data directory must match exactly one writable Docker bind")
    expected_container_path = mounts[0]["Destination"].rstrip("/") + "/pg_hba.conf"
    if sql(config, "SHOW hba_file") != expected_container_path:
        raise FreezeError("Running server HBA path does not match the verified bind")
    if sql(config, "SELECT rolsuper FROM pg_roles WHERE rolname=current_user") != "t":
        raise FreezeError("The existing maintenance role must be a PostgreSQL superuser")
    if config["scope"] == "cluster" and not allow_inventory_drift:
        actual = sql(config, "SELECT datname FROM pg_database WHERE datallowconn ORDER BY datname").splitlines()
        assert_inventory(config, actual)
    if not allow_hba_errors and sql(config, "SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL") != "0":
        raise FreezeError("Current HBA configuration already contains a parse error")
    return hba, file_info


def reload_checked(config: dict, prior_load_time: str) -> None:
    if sql(config, "SELECT pg_reload_conf()") != "t":
        raise FreezeError("PostgreSQL refused the configuration reload")
    for _ in range(50):
        if sql(config, "SELECT pg_conf_load_time()::text") != prior_load_time:
            break
        time.sleep(0.1)
    else:
        raise FreezeError("PostgreSQL reload was not observed")
    if sql(config, "SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL") != "0":
        raise FreezeError("Reloaded HBA configuration contains parse errors")


def probe_app_rejected(config: dict) -> None:
    inspect = json.loads(run(["docker", "inspect", config["app_container"]]))
    if len(inspect) != 1 or not inspect[0]["State"]["Running"] or inspect[0]["HostConfig"]["NetworkMode"] != "host":
        raise FreezeError("The expected running host-network CRM is unavailable for the rejection probe")
    script = r'''const {Client}=require('pg');(async()=>{const s=process.env.DATABASE_URL_UNPOOLED||process.env.DATABASE_URL;
const u=new URL(s);if(decodeURIComponent(u.pathname.slice(1))!==process.argv[1])process.exit(20);
const c=new Client({connectionString:s,connectionTimeoutMillis:5000});try{await c.connect();await c.end();process.exit(21)}catch(e){
if(e.code==='28000' && /pg_hba\.conf rejects connection/i.test(e.message))process.exit(0);process.exit(22)}})().catch(()=>process.exit(23));'''
    run(["docker", "exec", config["app_container"], "node", "-e", script, config["database"]])


def probe_host_rejected(config: dict) -> None:
    # Unlike the initial app probe, this works after the live app is stopped.
    # It contains no password and succeeds only for the expected HBA rejection;
    # connection errors and authentication failures are not accepted as proof.
    inspection = json.loads(run(["docker", "inspect", config["app_container"]]))
    if len(inspection) != 1 or inspection[0]["HostConfig"]["NetworkMode"] != "host":
        raise FreezeError("The reviewed CRM container cannot be used for the network probe")
    image_id = inspection[0].get("Image", "")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", image_id):
        raise FreezeError("The reviewed CRM image identity is invalid")
    script = r'''const {Client}=require('pg');(async()=>{const c=new Client({host:'127.0.0.1',port:5432,user:process.argv[1],database:process.argv[2],password:'',ssl:false,connectionTimeoutMillis:5000});
try{await c.connect();await c.end();process.exit(21)}catch(e){if(e.code==='28000' && /pg_hba\.conf rejects connection/i.test(e.message))process.exit(0);process.exit(22)}})().catch(()=>process.exit(23));'''
    run(["docker", "run", "--rm", "--network", "host", "--entrypoint", "node", image_id, "-e", script,
         config["role"], config["database"]])


def state_paths(config: dict) -> tuple[Path, Path]:
    root = Path(config["state_dir"])
    return root / (config["session"] + ".json"), root / (config["session"] + ".hba.backup")


def state_read(config: dict) -> tuple[dict, bytes]:
    manifest_path, backup_path = state_paths(config)
    for p in (manifest_path, backup_path):
        info = p.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o600:
            raise FreezeError("Freeze state is not a private root-owned regular file")
    state = json.loads(manifest_path.read_text("utf-8"))
    backup = backup_path.read_bytes()
    if state["config"] != config or digest(backup) != state["original_hash"]:
        raise FreezeError("Freeze state or backup does not match this session")
    return state, backup


def session_count(config: dict) -> int:
    scope = "" if config["scope"] == "cluster" else " AND datname=current_database()"
    return int(sql(config, "SELECT count(*) FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND backend_type='client backend'" + scope))


def assert_no_background_write_hazards(config: dict) -> None:
    # HBA rules affect incoming client authentication, not already-prepared
    # transactions or server-side scheduling/replication workers.
    cluster = config["scope"] == "cluster"
    checks = [
        "SELECT count(*) FROM pg_prepared_xacts" + ("" if cluster else " WHERE database=current_database()"),
        "SELECT count(*) FROM pg_subscription WHERE subenabled" + ("" if cluster else " AND subdbid=(SELECT oid FROM pg_database WHERE datname=current_database())"),
        "SELECT count(*) FROM pg_stat_activity WHERE datname IS NOT NULL AND pid<>pg_backend_pid() AND backend_type NOT IN ('client backend','autovacuum worker')" + ("" if cluster else " AND datname=current_database()"),
    ]
    if cluster:
        checks.append("SELECT count(*) FROM pg_stat_activity WHERE backend_type='walsender'")
    if any(int(sql(config, query)) != 0 for query in checks):
        raise FreezeError("Prepared transactions, enabled subscriptions, background jobs or workers require separate review")
    databases = config["approved_databases"] if cluster else [config["database"]]
    for database in databases:
        if int(sql(config, "SELECT count(*) FROM pg_extension WHERE extname IN ('pg_cron','pg_background','pg_timetable','timescaledb')", database)):
            raise FreezeError("An installed background-worker extension requires separate review")


def terminate_clients(config: dict) -> None:
    # Caller explicitly opted in; this can abort in-flight work. Never terminate
    # any other database or the psql connection executing this statement.
    scope = "" if config["scope"] == "cluster" else " AND datname=current_database()"
    failed = int(sql(config, "SELECT count(*) FILTER (WHERE NOT terminated) FROM (SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND backend_type='client backend'" + scope + ") x"))
    if failed:
        raise FreezeError("One or more existing client sessions could not be terminated")


def restore(config: dict, recovery_ack: bool) -> None:
    # An invalid staged HBA file is exactly when restoring the verified original
    # may be necessary. Do not require the staged file to parse first.
    hba, _ = validate_target(config, allow_hba_errors=True, allow_inventory_drift=True)
    state, original = state_read(config)
    if state["phase"] == "cutover_started" and not recovery_ack:
        raise FreezeError("Cutover has started; explicit reviewed-recovery acknowledgement is required before restoring network access")
    timestamp = sql(config, "SELECT pg_conf_load_time()::text")
    atomic_replace(hba, original, {**state["file"], "expected_hash": state["frozen_hash"]})
    reload_checked(config, timestamp)
    if hba.read_bytes() != original:
        raise FreezeError("Original HBA bytes do not match after restoration")
    print("Original HBA bytes and metadata restored and configuration reloaded.")


def freeze(config: dict, wait_seconds: int, terminate: bool) -> None:
    hba, info = validate_target(config)
    assert_no_background_write_hazards(config)
    manifest_path, backup_path = state_paths(config)
    if manifest_path.exists() or backup_path.exists():
        raise FreezeError("Maintenance state already exists; refusing to reuse it")
    original = hba.read_bytes()
    frozen = render_freeze(original, config["database"], config["session"], config["scope"])
    state = {"version": 1, "config": config, "phase": "installed", "original_hash": digest(original),
             "frozen_hash": digest(frozen), "file": {"uid": info.st_uid, "gid": info.st_gid, "mode": stat.S_IMODE(info.st_mode)}}
    write_exclusive(backup_path, original)
    write_exclusive(manifest_path, (json.dumps(state, sort_keys=True) + "\n").encode())
    fsync_dir(manifest_path.parent)
    try:
        timestamp = sql(config, "SELECT pg_conf_load_time()::text")
        atomic_replace(hba, frozen, {**state["file"], "expected_hash": state["original_hash"]})
        reload_checked(config, timestamp)
        state["loaded_at"] = sql(config, "SELECT pg_conf_load_time()::text")
        # Record the observed reload before any cutover; a later reload is a
        # reason to fail closed, even when the file appears unchanged.
        old_state = secure_file(manifest_path, 0)
        atomic_replace(manifest_path, (json.dumps(state, sort_keys=True) + "\n").encode(),
                       {"uid": 0, "gid": old_state.st_gid, "mode": 0o600,
                        "expected_hash": digest(manifest_path.read_bytes())})
        probe_app_rejected(config)
        deadline = time.monotonic() + wait_seconds
        while session_count(config):
            if time.monotonic() >= deadline:
                if not terminate:
                    raise FreezeError("Existing CRM database clients did not drain; no sessions were terminated")
                terminate_clients(config)
                termination_deadline = time.monotonic() + 10
                while session_count(config) and time.monotonic() < termination_deadline:
                    time.sleep(0.25)
                break
            time.sleep(0.25)
        if session_count(config):
            raise FreezeError("A CRM database client remains after draining/termination")
        assert_no_background_write_hazards(config)
        print("Non-loopback network access rejected, CRM connection probe rejected, and existing clients drained.")
        print("WARNING: local sockets, exact database-container loopbacks, background workers and privileged Docker access remain unblocked.")
    except Exception:
        # os.replace may have succeeded even when a subsequent directory fsync
        # failed. Inspect bytes, not a flag set only after the whole helper.
        if hba.exists() and digest(hba.read_bytes()) == state["frozen_hash"]:
            try:
                restore(config, recovery_ack=False)
            except Exception as restoration_error:
                raise FreezeError("Freeze failed and automatic HBA restoration was not verified; operator recovery is required") from restoration_error
        raise


def mark_cutover(config: dict) -> None:
    hba, _ = validate_target(config)
    state, _ = state_read(config)
    if state["phase"] != "installed" or digest(hba.read_bytes()) != state["frozen_hash"]:
        raise FreezeError("Frozen HBA no longer matches the reviewed state")
    if not state.get("loaded_at") or sql(config, "SELECT pg_conf_load_time()::text") != state["loaded_at"]:
        raise FreezeError("PostgreSQL configuration was reloaded since the verified freeze")
    if session_count(config):
        raise FreezeError("Cannot start cutover while other CRM database clients exist")
    assert_no_background_write_hazards(config)
    state["phase"] = "cutover_started"
    manifest, _ = state_paths(config)
    contents = (json.dumps(state, sort_keys=True) + "\n").encode()
    old_info = secure_file(manifest, 0)
    atomic_replace(manifest, contents, {"uid": 0, "gid": old_info.st_gid, "mode": 0o600,
                                        "expected_hash": digest(manifest.read_bytes())})
    print("Cutover marked started; network restoration now requires reviewed recovery acknowledgement.")


def verify_freeze(config: dict, require_cutover: bool = False) -> None:
    hba, _ = validate_target(config)
    state, _ = state_read(config)
    if state["phase"] not in ("installed", "cutover_started") or digest(hba.read_bytes()) != state["frozen_hash"]:
        raise FreezeError("Frozen HBA no longer matches the reviewed state")
    if require_cutover and state["phase"] != "cutover_started":
        raise FreezeError("The durable cutover guard was not set before the mutation")
    if not state.get("loaded_at") or sql(config, "SELECT pg_conf_load_time()::text") != state["loaded_at"]:
        raise FreezeError("PostgreSQL configuration was reloaded since the verified freeze")
    assert_no_background_write_hazards(config)
    if session_count(config):
        raise FreezeError("An unexpected client session exists while the freeze is being verified")
    probe_host_rejected(config)
    # Probe may race an outside reload, so check both again after it completes.
    if digest(hba.read_bytes()) != state["frozen_hash"] or sql(config, "SELECT pg_conf_load_time()::text") != state["loaded_at"]:
        raise FreezeError("Freeze changed during the host-network probe")
    print("Freeze state, absence of client sessions, and host-network rejection verified.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["freeze", "verify", "mark-cutover", "restore"])
    parser.add_argument("--container", required=True)
    parser.add_argument("--app-container", required=True)
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--state-dir", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--role", required=True)
    parser.add_argument("--session", required=True)
    parser.add_argument("--scope", choices=["database", "cluster"], default="database")
    parser.add_argument("--approved-databases", default="", help="Comma-separated exact connectable database inventory; required for cluster scope")
    parser.add_argument("--wait-seconds", type=int, default=15)
    parser.add_argument("--terminate-existing", action="store_true")
    parser.add_argument("--require-cutover", action="store_true")
    parser.add_argument("--reviewed-recovery-ack", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.wait_seconds <= 300:
        raise FreezeError("Wait duration must be between 0 and 300 seconds")
    approved = args.approved_databases.split(",") if args.approved_databases else []
    for database in approved:
        checked_identifier(database)
    if len(approved) != len(set(approved)) or (args.scope == "cluster" and (not approved or args.database not in approved)) or (args.scope == "database" and approved):
        raise FreezeError("Provide the exact, unique connectable inventory only for cluster scope, including the CRM database")
    config = {k: getattr(args, k) for k in ("container", "app_container", "data_dir", "state_dir", "database", "role", "session", "scope")}
    config["approved_databases"] = sorted(approved)
    validate_target(config, allow_hba_errors=args.action == "restore", allow_inventory_drift=args.action == "restore")
    lock_path = Path(args.state_dir) / ".aureum-hba-controller.lock"
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o600:
            raise FreezeError("Controller lock file is not private and root-owned")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action == "freeze":
            freeze(config, args.wait_seconds, args.terminate_existing)
        elif args.action == "verify":
            verify_freeze(config, require_cutover=args.require_cutover)
        elif args.action == "mark-cutover":
            mark_cutover(config)
        else:
            restore(config, args.reviewed_recovery_ack)
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        main()
    except (FreezeError, OSError, subprocess.SubprocessError, ValueError, KeyError) as error:
        print(f"HBA freeze controller failed: {error}", file=__import__("sys").stderr)
        raise SystemExit(1)
