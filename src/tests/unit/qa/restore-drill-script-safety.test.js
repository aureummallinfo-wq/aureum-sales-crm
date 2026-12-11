const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../scripts/verify-vps-postgres-restore.sh'), 'utf8');

test('restore drill is isolated from production containers and connection strings', () => {
  assert.match(source, /dump_input="\$\{1:-\}"/);
  assert.match(source, /docker network create --internal/);
  assert.match(source, /--network none/);
  assert.match(source, /source=\$\{dump_path\},destination=\/restore-source\.dump,readonly/);
  assert.match(source, /staging_url="postgresql:\/\/\$\{restore_user\}:\$\{restore_password\}@\$\{container_name\}:5432\/\$\{restore_db\}"/);
  assert.match(source, /printf 'DATABASE_URL_UNPOOLED=%s\\n' "\$staging_url" > "\$stage_env_file"/);
  assert.match(source, /--env-file "\$stage_env_file"/);
  assert.doesNotMatch(source, /docker inspect.*aureum-sales-crm/);
  assert.doesNotMatch(source, /aureum-sales-crm/);
  assert.doesNotMatch(source, /aureum-postgres/);
  assert.doesNotMatch(source, /(?:^|\s)(?:-p|--publish)(?:\s|=)/m);
});

test('backup and restore defaults use the same production PostgreSQL major version', () => {
  const backupSource = fs.readFileSync(path.resolve(__dirname, '../../../../scripts/backup-vps-postgres.sh'), 'utf8');
  assert.match(backupSource, /AUREUM_PGDUMP_IMAGE:-postgres:16-alpine/);
  assert.match(source, /AUREUM_RESTORE_DRILL_POSTGRES_IMAGE:-postgres:16-alpine/);
});

test('restore drill cleans up only exact labeled temporary resources', () => {
  assert.match(source, /\^aureum-crm-restore-drill-/);
  assert.match(source, /com\.aureum\.purpose=restore-drill/);
  assert.match(source, /com\.aureum\.run-id/);
  assert.match(source, /safe_resource_name "\$container_name"/);
  assert.match(source, /safe_resource_name "\$network_name"/);
  assert.match(source, /docker rm -f -v "\$container_name"/);
  assert.match(source, /trap cleanup EXIT/);
});

test('restore drill verifies archive, restore, schema, ledger, and aggregate counts', () => {
  assert.match(source, /manifest_input="\$\{2:-\}"/);
  assert.match(source, /manifest_input="\$\{dump_input\}\.sha256"/);
  assert.match(source, /manifest_name" == "\$\{dump_name\}\.sha256"/);
  assert.match(source, /"\$dump_name" =~ \^\[A-Za-z0-9\]\[A-Za-z0-9\._-\]\*\$/);
  assert.match(source, /expected_manifest_line="\$\(cd -- "\$dump_dir" && sha256sum -- "\$dump_name"\)"/);
  assert.match(source, /"\$manifest_line" == "\$expected_manifest_line"/);
  assert.match(source, /exact SHA-256 and filename of the supplied dump/);
  assert.match(source, /sha256sum --check --strict "\$manifest_name"/);
  assert.match(source, /pg_restore --list/);
  assert.match(source, /--no-owner/);
  assert.match(source, /--no-acl/);
  assert.match(source, /--exit-on-error/);
  for (const object of ['crm.schema_migrations', 'crm.workspaces', 'crm.users', 'crm.leads', 'crm.customers', 'crm.follow_ups']) {
    assert.ok(source.includes(`('${object}')`), `missing required-object check for ${object}`);
  }
  assert.match(source, /Latest recorded migration/);
  assert.match(source, /Restore-drill aggregate counts/);
});
