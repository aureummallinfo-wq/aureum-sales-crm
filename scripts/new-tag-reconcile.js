#!/usr/bin/env node
'use strict';

// Deliberately not a deployment migration: the live filter projects New from
// task history, so physical removal of legacy manual labels can be reviewed
// and run in a separate maintenance window. No production target is inferred.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MANUAL_NEW = /^(?:new|active)$/i;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function workspaceId(value) {
  if (!UUID.test(value || '')) throw new Error('NEW_TAG_WORKSPACE_UUID_REQUIRED');
  return value.toLowerCase();
}

// Preserve all non-New labels exactly, including duplicates, ordering and
// unrecognized legacy JSON. Delimited strings are only normalized when a
// manual New/Active label actually exists and needs to be removed.
function removeManualNew(value) {
  const array = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[|;,]/) : null;
  if (!array) return { changed: false, value };
  const matching = item => typeof item === 'string' && MANUAL_NEW.test(item.trim());
  if (!array.some(matching)) return { changed: false, value };
  return { changed: true, value: array.filter(item => !matching(item)) };
}

async function authorize(client, workspace, token) {
  if (typeof token !== 'string' || !token.trim() || token.length > 4096) throw new Error('NEW_TAG_SESSION_REQUIRED');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const { rows } = await client.query(`SELECT u.id AS actor_id
    FROM crm.sessions s JOIN crm.users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND u.workspace_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
      AND u.role_key='super_admin' AND u.status='active' AND u.deleted_at IS NULL
      AND coalesce(u.must_change_password,false)=false`, [tokenHash, workspace]);
  if (rows.length !== 1) throw new Error('NEW_TAG_FORBIDDEN');
  return rows[0].actor_id;
}

async function transaction(client, work) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='60s'");
    return await work();
  } finally { await client.query('ROLLBACK'); }
}

async function readPlan(client, workspace, actorId) {
  const { sqlLeadIsNew } = require('../backend/lead-new-lifecycle-sql');
  // Use the SAME server-side policy as the list and facet. Never assume a
  // saved status, owner change, or manually assigned tag proves work.
  const leadRows = (await client.query(`SELECT l.id,ls.name AS status,l.metadata->'tags' AS tags,
    (${sqlLeadIsNew('l', 'ls.name')}) AS is_new
    FROM crm.leads l LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=l.workspace_id
    WHERE l.workspace_id=$1 AND l.deleted_at IS NULL ORDER BY l.id`, [workspace])).rows;
  const customerRows = (await client.query(`SELECT id,lead_id,customer_status,metadata->'tags' AS tags
    FROM crm.customers WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY id`, [workspace])).rows;
  const assignments = (await client.query(`SELECT a.lead_id,a.tag_id,a.assigned_by,a.assigned_at
    FROM crm.lead_tag_assignments a JOIN crm.leads l ON l.id=a.lead_id AND l.deleted_at IS NULL
    JOIN crm.lead_tags t ON t.id=a.tag_id AND t.workspace_id=l.workspace_id
    WHERE l.workspace_id=$1 AND lower(btrim(t.name)) IN ('new','active') ORDER BY a.lead_id,a.tag_id`, [workspace])).rows;
  const leadChanges = leadRows.filter(row => removeManualNew(row.tags).changed).map(row => ({
    id: row.id, before: row.tags, after: removeManualNew(row.tags).value
  }));
  const customerChanges = customerRows.filter(row => removeManualNew(row.tags).changed).map(row => ({
    id: row.id, before: row.tags, after: removeManualNew(row.tags).value
  }));
  const currentNew = leadRows.filter(row => row.is_new).length;
  const rawStoredNew = leadChanges.length;
  const staleRawNew = leadRows.filter(row => !row.is_new && removeManualNew(row.tags).changed).length;
  const labelsMatch = row => MANUAL_NEW.test(String(row.status ?? '').trim());
  const snapshot = { version: 1, workspace, actorId, leadRows, customerRows, assignments };
  return {
    ...snapshot, leadChanges, customerChanges, reviewedDigest: hash(snapshot),
    summary: {
      totalLeads: leadRows.length, projectedNew: currentNew, rawStoredNew, staleRawNew,
      storedNewStatusButNotNew: leadRows.filter(row => labelsMatch(row) && !row.is_new).length,
      projectedNewWithoutRawNew: leadRows.filter(row => row.is_new && !removeManualNew(row.tags).changed).length,
      leadLabelsToClean: leadChanges.length, customerLabelsToClean: customerChanges.length,
      oldLeadTagAssignmentsToRemove: assignments.length
    }
  };
}

async function previewNewTagReconciliation(client, workspace, token) {
  workspace = workspaceId(workspace);
  return transaction(client, async () => readPlan(client, workspace, await authorize(client, workspace, token)));
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--preview') args.shift();
  const [workspace, planFile] = args;
  if (args.length !== 2 || !UUID.test(workspace || '') || !planFile || !process.env.DATABASE_URL_UNPOOLED && !process.env.DATABASE_URL) {
    throw new Error('Usage: node scripts/new-tag-reconcile.js [--preview] WORKSPACE_UUID PRIVATE_PLAN.json; provide DATABASE_URL[_UNPOOLED] and a Super Admin session token on stdin. This utility is READ-ONLY.');
  }
  if (process.platform === 'win32') throw new Error('Use a protected POSIX environment for private plan permissions.');
  const token = fs.readFileSync(0, 'utf8').replace(/[\r\n]+$/, '');
  const { Client } = require('pg');
  const client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    const plan = await previewNewTagReconciliation(client, workspace, token);
    fs.writeFileSync(planFile, JSON.stringify(plan) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ dryRun: true, reviewedDigest: plan.reviewedDigest, ...plan.summary }));
  } finally { await client.end(); }
}

if (require.main === module) main().catch(error => { console.error(`New tag reconciliation failed: ${error.message}`); process.exitCode = 1; });
module.exports = { removeManualNew, previewNewTagReconciliation };
