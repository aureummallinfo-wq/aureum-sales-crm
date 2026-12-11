const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(
  path.resolve(__dirname, '../../../../scripts/backup-vps-postgres.sh'),
  'utf8',
);

test('backup output is constrained to a resolved approved root with no symlink components', () => {
  assert.match(source, /AUREUM_DB_BACKUP_APPROVED_ROOT:-\/opt\/aureum-sales-crm\/backups/);
  assert.match(source, /reject_symlink_components\(\)/);
  assert.match(source, /\[\[ ! -L "\$current" \]\]/);
  assert.match(source, /approved_root="\$\(readlink -m -- "\$approved_root_input"\)"/);
  assert.match(source, /case "\$approved_root" in/);
  assert.match(source, /resolved_backup_root="\$\(readlink -f -- "\$backup_root_input"\)"/);
  assert.match(source, /"\$resolved_approved_root"\/\*/);
  assert.match(source, /The approved backup root is too broad/);
  assert.match(source, /contains unsafe characters/);
});

test('database credentials use a private temporary env file and never a Docker env argv value', () => {
  assert.match(source, /mktemp \/tmp\/aureum-crm-backup-env\.XXXXXX/);
  assert.match(source, /chmod 600 -- "\$env_file"/);
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /rm -f -- "\$env_file"/);
  assert.equal((source.match(/--env-file "\$env_file"/g) || []).length, 2);
  assert.doesNotMatch(source, /--env(?:ironment)?(?:=|\s)+["']?DATABASE_URL=/);
});

test('backup preflight sizes the database and requires a configurable free-space margin', () => {
  assert.match(source, /AUREUM_DB_BACKUP_SAFETY_PERCENT:-150/);
  assert.match(source, /AUREUM_DB_BACKUP_RESERVE_BYTES:-536870912/);
  assert.match(source, /SELECT pg_database_size\(current_database\(\)\)/);
  assert.match(source, /df -PB1 -- "\$backup_root"/);
  assert.match(source, /available_bytes >= required_bytes/);
});

test('backup publication validates a partial archive and atomically publishes dump and checksum', () => {
  assert.match(source, /partial_path="\$\{backup_path\}\.partial"/);
  assert.match(source, /! -L "\$partial_path" && -f "\$partial_path"/);
  assert.match(source, /pg_restore --list "\/backup\/\$BACKUP_FILE"/);
  assert.match(source, /sync -f -- "\$partial_path"/);
  assert.match(source, /mv -n -- "\$partial_path" "\$backup_path"/);
  assert.match(source, /manifest_path="\$\{backup_path\}\.sha256"/);
  assert.match(source, /sha256sum -- "\$backup_name"/);
  assert.match(source, /mv -n -- "\$manifest_partial" "\$manifest_path"/);
  assert.match(source, /chmod 600 -- "\$backup_path"/);
  assert.match(source, /chmod 600 -- "\$manifest_partial"/);
  assert.match(source, /sync -f -- "\$backup_root"/);
});

test('backup publishes exact artifact paths only through an optional caller-owned result file', () => {
  assert.match(source, /AUREUM_DB_BACKUP_RESULT_FILE/);
  assert.match(source, /-O "\$result_file_input"/);
  assert.match(source, /! -L "\$result_file_input"/);
  assert.match(source, /! -s "\$result_file_input"/);
  assert.match(source, /chmod 600 -- "\$result_file"/);
  assert.match(source, /printf 'dump_path=%s\\nmanifest_path=%s\\n'/);
  assert.match(source, /sync -f -- "\$result_file"/);
});

test('backup client defaults to PostgreSQL 16 and the script never prunes retained backups', () => {
  assert.match(source, /AUREUM_PGDUMP_IMAGE:-postgres:16-alpine/);
  assert.match(source, /\*:latest\|\*:latest@\*/);
  assert.doesNotMatch(source, /\brm\s+-rf\b/);
  assert.doesNotMatch(source, /\bfind\b[^\n]*(?:-delete|--delete)/);
  assert.doesNotMatch(source, /docker\s+(?:system|volume|image|container)\s+prune/);
});
