// Schema-only release gate for the VPS PostgreSQL database.
//
// Unlike migrate-database.js this never imports the legacy aureum_crm_state
// snapshot, and it runs each migration file at most once: applied files are
// recorded in crm.schema_migrations. Several older files rewrite data (team
// consolidation, status renames, reconciliation), so re-running them on every
// release would keep changing live records.
//
//   --status                 read-only list of applied/pending files, drift and required checks (default)
//   --baseline-through=NNN   one-time: record files up to NNN as already applied, without running them
//   --apply [--through=NNN]  apply pending files in order, each in its own transaction
//   --require-current        read-only; fail unless the ledger and required schema are current
//
// Output is limited to file names, schema checks and aggregate row counts.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createPostgresSql } = require('../backend/db/sql-client');

const EXIT_PENDING = 3;
const EXIT_NO_BASELINE = 4;
const EXIT_LEDGER_DRIFT = 5;
const migrationsDir = path.resolve(__dirname, '..', 'db', 'migrations');
const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const optionArgument = name => args.find(arg => arg === `--${name}` || arg.startsWith(`--${name}=`));

function migrationNumberOption(name) {
  const argument = optionArgument(name);
  if (!argument) return '';
  const value = argument.slice(`--${name}=`.length);
  if (!/^\d{3}$/.test(value)) throw new Error(`--${name} needs exactly three digits, for example 014.`);
  return value;
}

// Objects the deployed code queries directly, with the file that creates them.
const REQUIRED_OBJECTS = [
  ['010_request_rate_limits.sql', 'table', 'crm.request_rate_limits'],
  ['012_opportunity_closure.sql', 'column', 'leads', 'lifecycle_version'],
  ['012_opportunity_closure.sql', 'column', 'follow_ups', 'cancelled_by_closure'],
  ['012_opportunity_closure.sql', 'column', 'outbox_events', 'cancelled_at'],
  ['012_opportunity_closure.sql', 'function', 'crm.transition_opportunity(uuid,uuid,uuid,text,text,jsonb,text)'],
  ['013_reconcile_legacy_not_interested.sql', 'function', 'crm.reconcile_legacy_closed_opportunities()'],
  ['014_edit_saved_notes.sql', 'column', 'lead_notes', 'version'],
  ['014_edit_saved_notes.sql', 'column', 'lead_notes', 'edited_by'],
  ['014_edit_saved_notes.sql', 'column', 'customer_notes', 'version'],
  ['014_edit_saved_notes.sql', 'column', 'customer_notes', 'edited_by'],
  ['014_edit_saved_notes.sql', 'table', 'crm.note_revisions'],
  ['014_edit_saved_notes.sql', 'function', 'crm.edit_saved_note(uuid,text,uuid,uuid,uuid,integer,text)'],
  ['015_meta_crm_feedback.sql', 'column', 'outbox_events', 'claimed_at'],
  ['022_android_app_releases.sql', 'table', 'crm.app_releases'],
  ['023_lead_received_at.sql', 'column', 'leads', 'received_at'],
  ['035_goal_workspace_access.sql', 'column', 'users', 'screen_access'],
  ['035_goal_workspace_access.sql', 'table', 'crm.goals'],
  ['036_lead_reassignment_acknowledgement.sql', 'column', 'lead_assignment_history', 'event_type'],
  ['036_lead_reassignment_acknowledgement.sql', 'column', 'lead_assignment_history', 'reassignment_reason'],
  ['036_lead_reassignment_acknowledgement.sql', 'column', 'lead_assignment_history', 'acknowledged_at'],
  ['037_meta_assignment_needs_action.sql', 'column', 'lead_assignment_history', 'requires_action'],
  ['037_meta_assignment_needs_action.sql', 'column', 'lead_assignment_history', 'first_action_at'],
  ['037_meta_assignment_needs_action.sql', 'column', 'lead_assignment_history', 'assignment_source'],
  ['040_merge_closed_lost_into_not_interested.sql', 'function', 'crm.transition_opportunity(uuid,uuid,uuid,text,text,jsonb,text)'],
  ['042_manager_coaching_actions.sql', 'table', 'crm.manager_coaching_actions'],
  ['042_manager_coaching_actions.sql', 'table', 'crm.manager_coaching_action_events'],
  ['043_followup_task_centre_v2.sql', 'column', 'leads', 'lead_temperature'],
  ['043_followup_task_centre_v2.sql', 'column', 'leads', 'lead_temperature_rank'],
  ['043_followup_task_centre_v2.sql', 'table', 'crm.lead_temperature_history'],
  ['043_followup_task_centre_v2.sql', 'table', 'crm.follow_up_evidence'],
  ['044_followup_command_receipts.sql', 'table', 'crm.follow_up_command_receipts'],
  ['045_lead_multi_phone_storage.sql', 'table', 'crm.lead_phone_numbers'],
  ['045_lead_multi_phone_storage.sql', 'function', 'crm.sync_lead_phone_numbers(uuid)'],
  ['046_pakistan_city_normalization.sql', 'table', 'crm.pakistan_city_aliases'],
  ['046_pakistan_city_normalization.sql', 'function', 'crm.normalize_pakistan_city(text)'],
  ['047_lead_bank.sql', 'table', 'crm.lead_bank_import_batches'],
  ['047_lead_bank.sql', 'table', 'crm.lead_bank_records'],
  ['047_lead_bank.sql', 'table', 'crm.lead_bank_phones'],
  ['047_lead_bank.sql', 'table', 'crm.lead_bank_claim_receipts'],
  ['047_lead_bank.sql', 'function', 'crm.publish_lead_bank_batch(uuid,uuid,uuid)'],
  ['047_lead_bank.sql', 'function', 'crm.claim_lead_bank_record(uuid,uuid,uuid,text,text,integer,text,boolean)'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_shifts'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_employees'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_roster'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_devices'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_punches'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_device_users'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_corrections'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_leaves'],
  ['049_hr_attendance.sql', 'table', 'crm.hr_holidays'],
  ['050_hr_payroll.sql', 'table', 'crm.hr_leave_quotas'],
  ['050_hr_payroll.sql', 'table', 'crm.hr_overtime'],
  ['050_hr_payroll.sql', 'table', 'crm.hr_shift_swaps'],
  ['050_hr_payroll.sql', 'table', 'crm.hr_payroll_periods'],
  ['050_hr_payroll.sql', 'table', 'crm.hr_payslips'],
  ['055_hr_assets_handover.sql', 'table', 'crm.hr_assets'],
  ['055_hr_assets_handover.sql', 'table', 'crm.hr_asset_assignments'],
  ['055_hr_assets_handover.sql', 'index', 'crm.idx_hr_assets_workspace_asset_tag_ci'],
  ['055_hr_assets_handover.sql', 'index', 'crm.idx_hr_asset_assignments_one_active_asset'],
  ['055_hr_assets_handover.sql', 'function', 'crm.guard_hr_asset_assignment_history()'],
  ['056_hr_effective_employee_lifecycle.sql', 'table', 'crm.hr_employment_episodes'],
  ['056_hr_effective_employee_lifecycle.sql', 'table', 'crm.hr_employee_job_history'],
  ['056_hr_effective_employee_lifecycle.sql', 'table', 'crm.hr_employee_pin_history'],
  ['056_hr_effective_employee_lifecycle.sql', 'table', 'crm.hr_employee_compensation_history'],
  ['056_hr_effective_employee_lifecycle.sql', 'index', 'crm.idx_hr_employment_episodes_one_open'],
  ['056_hr_effective_employee_lifecycle.sql', 'index', 'crm.idx_hr_employee_compensation_open_effective'],
  ['056_hr_effective_employee_lifecycle.sql', 'function', 'crm.validate_hr_employee_pin_history()'],
  ['056_hr_effective_employee_lifecycle.sql', 'function', 'crm.guard_hr_employee_compensation_history()'],
  ['057_hr_attendance_accounting_integrity.sql', 'table', 'crm.hr_leave_policies'],
  ['057_hr_attendance_accounting_integrity.sql', 'table', 'crm.hr_leave_day_charges'],
  ['057_hr_attendance_accounting_integrity.sql', 'table', 'crm.hr_payroll_adjustment_requests'],
  ['057_hr_attendance_accounting_integrity.sql', 'table', 'crm.hr_overtime_payroll_allocations'],
  ['057_hr_attendance_accounting_integrity.sql', 'index', 'crm.idx_hr_corrections_revision'],
  ['057_hr_attendance_accounting_integrity.sql', 'index', 'crm.idx_hr_leave_day_charges_employee_date'],
  ['057_hr_attendance_accounting_integrity.sql', 'index', 'crm.idx_hr_payroll_adjustment_requests_queue'],
  ['057_hr_attendance_accounting_integrity.sql', 'index', 'crm.idx_hr_overtime_payroll_allocations_period'],
  ['057_hr_attendance_accounting_integrity.sql', 'function', 'crm.guard_hr_correction_history()'],
  ['057_hr_attendance_accounting_integrity.sql', 'function', 'crm.guard_hr_leave_day_charge()'],
  ['057_hr_attendance_accounting_integrity.sql', 'function', 'crm.guard_hr_payroll_adjustment_request()'],
  ['057_hr_attendance_accounting_integrity.sql', 'function', 'crm.guard_hr_overtime_payroll_allocation()'],
  ['057_hr_attendance_accounting_integrity.sql', 'function', 'crm.guard_hr_overtime_paid_state()'],
  ['061_new_lead_evidence_indexes.sql', 'index', 'crm.idx_crm_lead_activities_lead_history'],
  ['061_new_lead_evidence_indexes.sql', 'index', 'crm.idx_crm_lead_notes_lead_history'],
  ['061_new_lead_evidence_indexes.sql', 'index', 'crm.idx_crm_customer_activities_customer_history'],
  ['061_new_lead_evidence_indexes.sql', 'index', 'crm.idx_crm_customer_notes_customer_history'],
  ['061_new_lead_evidence_indexes.sql', 'index', 'crm.idx_crm_followups_workspace_lead_history'],
  ['061_new_lead_evidence_indexes.sql', 'index', 'crm.idx_crm_followups_workspace_customer_history'],
  ['063_lead_response_alerts.sql', 'index', 'crm.idx_crm_lead_response_assignment_audit'],
  ['063_lead_response_alerts.sql', 'index', 'crm.idx_crm_lead_response_work_audit'],
  ['063_lead_response_alerts.sql', 'index', 'crm.idx_crm_lead_response_notifications'],
  ['063_lead_response_alerts.sql', 'index', 'crm.idx_crm_assignment_lead_epoch_lookup'],
  ['064_lead_attention_alerts.sql', 'index', 'crm.idx_crm_leads_workspace_live_id'],
  ['064_lead_attention_alerts.sql', 'index', 'crm.idx_crm_lead_attention_notifications']
];
const REQUIRED_INVARIANTS = [
  {
    source: '041_canonical_not_interested_notifications.sql',
    label: 'canonical Not Interested notification definition is active and legacy definitions are inactive',
    table: 'crm.notification_definitions',
    query: `SELECT (
      EXISTS (
        SELECT 1 FROM crm.notification_definitions
        WHERE event_key = 'opportunity_not_interested' AND is_active = true
      ) AND NOT EXISTS (
        SELECT 1 FROM crm.notification_definitions
        WHERE event_key IN ('deal_closed_lost', 'opportunity_closed_lost') AND is_active = true
      )
    ) AS present`
  },
  {
    source: '043_followup_task_centre_v2.sql',
    label: 'lead temperature values and derived priority rank use the canonical scale',
    table: 'crm.leads',
    query: `SELECT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'crm.leads'::regclass
        AND conname = 'leads_lead_temperature_check'
    ) AND EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'crm'
        AND table_name = 'leads'
        AND column_name = 'lead_temperature_rank'
        AND is_generated = 'ALWAYS'
    ) AS present`
  },
  {
    source: '043_followup_task_centre_v2.sql',
    label: 'follow-up evidence lifecycle validation is active',
    table: 'crm.follow_up_evidence',
    query: `SELECT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'crm.follow_up_evidence'::regclass
        AND conname = 'follow_up_evidence_lifecycle_check'
    ) AS present`
  },
  {
    source: '044_followup_command_receipts.sql',
    label: 'follow-up command receipts enforce one idempotency key per actor command scope',
    table: 'crm.follow_up_command_receipts',
    query: `SELECT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'crm.follow_up_command_receipts'::regclass
        AND conname = 'follow_up_command_receipts_idempotency_unique'
        AND contype = 'u'
    ) AS present`
  },
  {
    source: '045_lead_multi_phone_storage.sql',
    label: 'active phone identities and primary numbers are uniquely constrained',
    table: 'crm.lead_phone_numbers',
    query: `SELECT (
      EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('crm.uq_lead_phone_numbers_active_identity')
          AND indisunique = true
          AND indpred IS NOT NULL
      ) AND EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('crm.uq_lead_phone_numbers_active_primary')
          AND indisunique = true
          AND indpred IS NOT NULL
      ) AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'crm'
          AND table_name = 'lead_phone_numbers'
          AND column_name = 'identity_key'
          AND is_generated = 'ALWAYS'
      )
    ) AS present`
  },
  {
    source: '045_lead_multi_phone_storage.sql',
    label: 'lead and customer phone synchronization and primary election triggers are active',
    table: 'crm.lead_phone_numbers',
    query: `SELECT NOT EXISTS (
      SELECT 1
      FROM (VALUES
        ('crm.lead_phone_numbers'::regclass, 'trg_ensure_lead_phone_primary_after_insert'),
        ('crm.lead_phone_numbers'::regclass, 'trg_ensure_lead_phone_primary_after_delete'),
        ('crm.lead_phone_numbers'::regclass, 'trg_ensure_lead_phone_primary_after_update'),
        ('crm.leads'::regclass, 'trg_sync_lead_phone_numbers_from_lead'),
        ('crm.customers'::regclass, 'trg_sync_lead_phone_numbers_from_customer')
      ) required(table_id, trigger_name)
      WHERE NOT EXISTS (
        SELECT 1
        FROM pg_trigger trigger_row
        WHERE trigger_row.tgrelid = required.table_id
          AND trigger_row.tgname = required.trigger_name
          AND NOT trigger_row.tgisinternal
          AND trigger_row.tgenabled <> 'D'
      )
    ) AS present`
  },
  {
    source: '046_pakistan_city_normalization.sql',
    label: 'Pakistan city catalogue and write-time canonicalization triggers are active',
    table: 'crm.pakistan_city_aliases',
    query: `SELECT (
      (SELECT count(DISTINCT canonical_city) FROM crm.pakistan_city_aliases) = 80
      AND crm.normalize_pakistan_city('LHR') = 'Lahore'
      AND crm.normalize_pakistan_city('D.G. Khan') = 'Dera Ghazi Khan'
      AND EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = 'crm.leads'::regclass
          AND tgname = 'trg_canonicalize_lead_city'
          AND NOT tgisinternal
          AND tgenabled <> 'D'
      )
      AND EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = 'crm.customers'::regclass
          AND tgname = 'trg_canonicalize_customer_city'
          AND NOT tgisinternal
          AND tgenabled <> 'D'
      )
    ) AS present`
  },
  {
    source: '047_lead_bank.sql',
    label: 'Lead Bank active memberships, searchable phones, and claim receipts keep their uniqueness safeguards',
    table: 'crm.lead_bank_records',
    query: `SELECT (
      EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('crm.uq_lead_bank_membership_active')
          AND indisunique = true
          AND indpred IS NOT NULL
      )
      AND EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('crm.uq_lead_bank_phone_primary')
          AND indisunique = true
          AND indpred IS NOT NULL
      )
      AND EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'crm.lead_bank_claim_receipts'::regclass
          AND conname = 'lead_bank_claim_receipt_unique'
          AND contype = 'u'
      )
    ) AS present`
  },
  {
    source: '061_new_lead_evidence_indexes.sql',
    label: 'lifetime NEW evidence lookup indexes are valid and match the reviewed columns',
    table: 'crm.leads',
    query: `SELECT NOT EXISTS (
  SELECT 1
  FROM (VALUES
    ('idx_crm_lead_activities_lead_history', 'lead_activities', 'lead_id', NULL::text),
    ('idx_crm_lead_notes_lead_history', 'lead_notes', 'lead_id', NULL::text),
    ('idx_crm_customer_activities_customer_history', 'customer_activities', 'customer_id', NULL::text),
    ('idx_crm_customer_notes_customer_history', 'customer_notes', 'customer_id', NULL::text),
    ('idx_crm_followups_workspace_lead_history', 'follow_ups', 'workspace_id', 'lead_id'),
    ('idx_crm_followups_workspace_customer_history', 'follow_ups', 'workspace_id', 'customer_id')
  ) expected(index_name, table_name, first_key, second_key)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace table_ns ON table_ns.oid = tbl.relnamespace
    JOIN pg_am access_method ON access_method.oid = idx.relam
    WHERE ns.nspname = 'crm' AND table_ns.nspname = 'crm'
      AND idx.relname = expected.index_name AND tbl.relname = expected.table_name
      AND access_method.amname = 'btree' AND i.indisvalid AND i.indisready
      AND NOT i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnatts = CASE WHEN expected.second_key IS NULL THEN 1 ELSE 2 END
      AND pg_get_indexdef(i.indexrelid, 1, true) = expected.first_key
      AND (expected.second_key IS NULL OR pg_get_indexdef(i.indexrelid, 2, true) = expected.second_key)
  )
) AS present`
  },
  {
    source: '063_lead_response_alerts.sql',
    label: 'lead response accountability lookup indexes have valid reviewed keys, directions and predicates',
    table: 'crm.lead_assignment_history',
    query: `SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('idx_crm_lead_response_assignment_audit', 'audit_events', 'workspace_id', 'entity_id',
          '(after_data ->> ''assignment_history_id''::text)', '0 0 0',
          'entity_type = ''lead''::text AND action = ''lead_assignment_epoch_started''::text'),
        ('idx_crm_lead_response_work_audit', 'audit_events', 'workspace_id', 'entity_id',
          '(after_data ->> ''assignment_history_id''::text)', '0 0 0',
          'entity_type = ''lead''::text AND action = ''lead_assignment_response_recorded''::text'),
        ('idx_crm_lead_response_notifications', 'notifications', 'user_id', 'related_entity_id',
          'event_key', '0 0 0', 'related_entity_type = ''lead_assignment_response''::text'),
        ('idx_crm_assignment_lead_epoch_lookup', 'lead_assignment_history', 'lead_id', 'created_at',
          'id', '0 3 3', NULL::text)
      ) expected(index_name, table_name, first_key, second_key, third_key, options, predicate)
      WHERE NOT EXISTS (
        SELECT 1 FROM pg_index i
        JOIN pg_class idx ON idx.oid = i.indexrelid
        JOIN pg_namespace ns ON ns.oid = idx.relnamespace
        JOIN pg_class tbl ON tbl.oid = i.indrelid
        JOIN pg_namespace table_ns ON table_ns.oid = tbl.relnamespace
        JOIN pg_am access_method ON access_method.oid = idx.relam
        WHERE ns.nspname = 'crm' AND table_ns.nspname = 'crm'
          AND idx.relname = expected.index_name AND tbl.relname = expected.table_name
          AND access_method.amname = 'btree' AND i.indisvalid AND i.indisready
          AND NOT i.indisunique AND i.indnatts = 3 AND i.indnkeyatts = 3
          AND i.indoption::text = expected.options
          AND pg_get_indexdef(i.indexrelid, 1, true) = expected.first_key
          AND pg_get_indexdef(i.indexrelid, 2, true) = expected.second_key
          AND pg_get_indexdef(i.indexrelid, 3, true) = expected.third_key
          AND pg_get_expr(i.indpred, i.indrelid, true) IS NOT DISTINCT FROM expected.predicate
      )
    ) AS present`
  },
  {
    source: '063_lead_response_alerts.sql',
    label: 'both lead response alert notification definitions are active',
    table: 'crm.notification_definitions',
    query: `SELECT count(*) = 2 AS present
      FROM crm.notification_definitions
      WHERE event_key IN ('lead_response_due_soon', 'lead_response_overdue') AND is_active = true`
  },
  {
    source: '064_lead_attention_alerts.sql',
    label: 'lead attention keyset and notification lookup indexes have reviewed keys and predicates',
    table: 'crm.leads',
    query: `SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('idx_crm_leads_workspace_live_id','leads','workspace_id','id',NULL::text,'0 0','deleted_at IS NULL'),
        ('idx_crm_lead_attention_notifications','notifications','user_id','related_entity_id','event_key','0 0 0','related_entity_type = ''lead_attention''::text')
      ) expected(index_name,table_name,first_key,second_key,third_key,options,predicate)
      WHERE NOT EXISTS (
        SELECT 1 FROM pg_index i
        JOIN pg_class idx ON idx.oid=i.indexrelid
        JOIN pg_namespace ns ON ns.oid=idx.relnamespace
        JOIN pg_class tbl ON tbl.oid=i.indrelid
        JOIN pg_namespace table_ns ON table_ns.oid=tbl.relnamespace
        JOIN pg_am access_method ON access_method.oid=idx.relam
        WHERE ns.nspname='crm' AND table_ns.nspname='crm'
          AND idx.relname=expected.index_name AND tbl.relname=expected.table_name
          AND access_method.amname='btree' AND i.indisvalid AND i.indisready
          AND NOT i.indisunique
          AND i.indnatts=CASE WHEN expected.third_key IS NULL THEN 2 ELSE 3 END
          AND i.indnkeyatts=i.indnatts AND i.indoption::text=expected.options
          AND pg_get_indexdef(i.indexrelid,1,true)=expected.first_key
          AND pg_get_indexdef(i.indexrelid,2,true)=expected.second_key
          AND (expected.third_key IS NULL OR pg_get_indexdef(i.indexrelid,3,true)=expected.third_key)
          AND pg_get_expr(i.indpred,i.indrelid,true)=expected.predicate
      )
    ) AS present`
  },
  {
    source: '064_lead_attention_alerts.sql',
    label: 'lead attention definition exists with reviewed event key',
    table: 'crm.notification_definitions',
    query: `SELECT count(*)=1 AS present FROM crm.notification_definitions
      WHERE event_key='lead_needs_attention'`
  }
];
const COUNTED_TABLES = ['leads', 'customers', 'lead_notes', 'customer_notes', 'lead_activities', 'customer_activities', 'follow_ups'];
// Migration 002 was extended in source after the original file had already
// been applied in production. Those additions are owned by later migrations
// 023, 035, 036, and 037. Accept only this exact historical ledger/source
// pair; any other checksum change still blocks the release.
const ACCEPTED_HISTORICAL_CHECKSUMS = new Map([
  ['002_production_crm_schema.sql', {
    recorded: 'fe501b00d1c718cedf5713a5a107c609af1a9f4aa447bf1ce1255782d440acbc',
    current: '4c0068e260861e021390d8077cab1ff022c220638a736dd53d11ac90c45edce1'
  }]
]);
// These migrations were applied by production release 05792eb before their
// functionality was consolidated into the current numbered migration set.
// The exact historical blobs remain in Git. Accept only their recorded SHA-256
// values; a reused name or altered ledger checksum remains blocking drift.
const ACCEPTED_REMOVED_MIGRATIONS = new Map([
  ['023_sales_activity_reporting.sql', '8ae517776958e0734e9bed88c42a2fb07b248a3401135305e05098e9af106a3a'],
  ['024_followup_command_center.sql', 'cd5f0dc5547b96ccca53e83ca7b2134c849726ac0c0347801a5d46523f7c35a2'],
  ['025_canonicalize_not_interested.sql', '60b6118d79c6ded130caab95e9d408023e11395e76f5f5161ec6930d8e2db477']
]);

function migrationFiles() {
  return fs.readdirSync(migrationsDir).filter(name => /^\d{3}_[\w-]+\.sql$/.test(name)).sort();
}

function connectionString() {
  const value = String(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || '').trim();
  if (!value) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is required.');
  let host = '';
  try { host = new URL(value).hostname.toLowerCase(); } catch { throw new Error('The database connection string is malformed.'); }
  if (host === 'neon.tech' || host.endsWith('.neon.tech')) throw new Error('This gate is for the VPS PostgreSQL database; refusing to run against Neon.');
  return value;
}

async function ensureLedger(client) {
  await client.query('CREATE SCHEMA IF NOT EXISTS crm');
  await client.query(`CREATE TABLE IF NOT EXISTS crm.schema_migrations (
    name text PRIMARY KEY,
    checksum text NOT NULL,
    baseline boolean NOT NULL DEFAULT false,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
}

function checksum(name) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(migrationsDir, name))).digest('hex');
}

function acceptedHistoricalChecksum(name, recorded) {
  const known = ACCEPTED_HISTORICAL_CHECKSUMS.get(name);
  return Boolean(known && recorded === known.recorded && checksum(name) === known.current);
}

function acceptedRemovedMigration(name, recorded) {
  return ACCEPTED_REMOVED_MIGRATIONS.get(name) === recorded;
}

async function readLedger(client) {
  const exists = (await client.query("SELECT to_regclass('crm.schema_migrations') IS NOT NULL AS present")).rows[0].present;
  if (!exists) return { exists: false, entries: new Map() };
  const { rows } = await client.query('SELECT name, checksum FROM crm.schema_migrations ORDER BY name');
  return { exists: true, entries: new Map(rows.map(row => [row.name, row.checksum])) };
}

async function checkObjects(client, through = '') {
  const missing = [];
  for (const [source, kind, name, column] of REQUIRED_OBJECTS) {
    if (through && source.slice(0, 3) > through) continue;
    let present;
    if (kind === 'column') present = (await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema='crm' AND table_name=$1 AND column_name=$2", [name, column])).rows.length > 0;
    else if (kind === 'table' || kind === 'index') present = (await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [name])).rows[0].present;
    else present = (await client.query('SELECT to_regprocedure($1) IS NOT NULL AS present', [name])).rows[0].present;
    if (!present) missing.push(`${kind} ${column ? `crm.${name}.${column}` : name} (from ${source})`);
  }
  return missing;
}

async function checkInvariants(client, through = '') {
  const missing = [];
  for (const invariant of REQUIRED_INVARIANTS) {
    if (through && invariant.source.slice(0, 3) > through) continue;
    const tableExists = (await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [invariant.table])).rows[0].present;
    const present = tableExists && (await client.query(invariant.query)).rows[0].present;
    if (!present) missing.push(`${invariant.label} (from ${invariant.source})`);
  }
  return missing;
}

async function counts(client) {
  const result = {};
  for (const table of COUNTED_TABLES) {
    const exists = (await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [`crm.${table}`])).rows[0].present;
    if (!exists) { result[table] = null; continue; }
    const hasDeletedAt = (await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema='crm' AND table_name=$1 AND column_name='deleted_at'", [table])).rows.length > 0;
    result[table] = Number((await client.query(`SELECT count(*) AS n FROM crm.${table}${hasDeletedAt ? ' WHERE deleted_at IS NULL' : ''}`)).rows[0].n);
  }
  return result;
}

async function status(client) {
  const files = migrationFiles();
  const localFiles = new Set(files);
  const currentLedger = await readLedger(client);
  const applied = files.filter(name => currentLedger.entries.has(name));
  const acceptedHistorical = [...currentLedger.entries.entries()]
    .filter(([name, recorded]) => localFiles.has(name)
      ? acceptedHistoricalChecksum(name, recorded)
      : acceptedRemovedMigration(name, recorded))
    .map(([name]) => name)
    .sort();
  return {
    baselined: currentLedger.entries.size > 0,
    applied,
    pending: files.filter(name => !currentLedger.entries.has(name)),
    acceptedHistorical,
    checksumMismatches: applied.filter(name => currentLedger.entries.get(name) !== checksum(name) && !acceptedHistorical.includes(name)),
    unknownApplied: [...currentLedger.entries.entries()]
      .filter(([name, recorded]) => !localFiles.has(name) && !acceptedRemovedMigration(name, recorded))
      .map(([name]) => name)
      .sort(),
    missingObjects: await checkObjects(client),
    missingInvariants: await checkInvariants(client)
  };
}

function hasLedgerDrift(current) {
  return current.checksumMismatches.length > 0 || current.unknownApplied.length > 0;
}

async function baseline(client, through) {
  if ((await readLedger(client)).entries.size) throw new Error('crm.schema_migrations already has entries; a baseline can only be recorded once.');
  const files = migrationFiles().filter(name => name.slice(0, 3) <= through);
  if (!files.length || files[files.length - 1].slice(0, 3) !== through) throw new Error(`No migration file exists for baseline ${through}.`);
  const missing = await checkObjects(client, through);
  const missingInvariants = await checkInvariants(client, through);
  if (missing.length || missingInvariants.length) {
    throw new Error(`Cannot baseline through ${through}; required checks failed: ${[...missing, ...missingInvariants].join('; ')}`);
  }
  await client.query('BEGIN');
  try {
    for (const name of files) await client.query('INSERT INTO crm.schema_migrations (name, checksum, baseline) VALUES ($1, $2, true)', [name, checksum(name)]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  return files;
}

async function apply(client, through) {
  const before = await status(client);
  if (!before.baselined) return { error: 'No baseline recorded. On an existing database run --baseline-through=NNN once with the last migration already applied.', exit: EXIT_NO_BASELINE };
  if (hasLedgerDrift(before)) {
    return {
      error: 'Migration ledger drift detected; no migration was applied.',
      checksumMismatches: before.checksumMismatches,
      unknownApplied: before.unknownApplied,
      exit: EXIT_LEDGER_DRIFT
    };
  }
  const files = before.pending.filter(name => !through || name.slice(0, 3) <= through);
  const countsBefore = await counts(client);
  const applied = [];
  for (const name of files) {
    await client.query('BEGIN');
    try {
      await client.query(fs.readFileSync(path.join(migrationsDir, name), 'utf8'));
      await client.query('INSERT INTO crm.schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum(name)]);
      await client.query('COMMIT');
      applied.push(name);
    } catch (error) {
      await client.query('ROLLBACK');
      throw new Error(`${name} failed and was rolled back (SQLSTATE ${error.code || 'unknown'}). Applied before it: ${applied.join(', ') || 'none'}.`);
    }
  }
  return { applied, countsBefore, countsAfter: await counts(client) };
}

function lockTimeoutMs() {
  const raw = String(process.env.AUREUM_SCHEMA_LOCK_TIMEOUT_MS || '10000');
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 60000) {
    throw new Error('AUREUM_SCHEMA_LOCK_TIMEOUT_MS must be an integer from 1 through 60000.');
  }
  return Number(raw);
}

async function acquireMigrationLock(client) {
  const timeout = lockTimeoutMs();
  const deadline = Date.now() + timeout;
  while (true) {
    const locked = (await client.query("SELECT pg_try_advisory_lock(hashtext('aureum_schema_migrations')) AS locked")).rows[0].locked;
    if (locked) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`Could not acquire the schema migration lock within ${timeout}ms.`);
    await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
  }
}

(async () => {
  const pool = createPostgresSql(connectionString()).pool;
  const client = await pool.connect();
  let locked = false;
  try {
    const baselineThrough = migrationNumberOption('baseline-through');
    const through = migrationNumberOption('through');
    if (baselineThrough || flag('apply')) {
      await acquireMigrationLock(client);
      locked = true;
    }
    if (baselineThrough) {
      await ensureLedger(client);
      console.log(JSON.stringify({ baselined: await baseline(client, baselineThrough) }));
      return;
    }
    if (flag('apply')) {
      const result = await apply(client, through);
      console.log(JSON.stringify(result));
      if (result.exit) process.exitCode = result.exit;
      return;
    }
    const current = await status(client);
    console.log(JSON.stringify({ ...current, counts: await counts(client) }));
    if (!current.baselined) process.exitCode = EXIT_NO_BASELINE;
    else if (hasLedgerDrift(current)) process.exitCode = EXIT_LEDGER_DRIFT;
    else if (flag('require-current')) process.exitCode = current.pending.length || current.missingObjects.length || current.missingInvariants.length ? 1 : 0;
    else if (current.pending.length) process.exitCode = EXIT_PENDING;
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtext('aureum_schema_migrations'))").catch(() => {});
    client.release();
    await pool.end();
  }
})().catch(error => { console.error(`schema gate: ${error.message}`); process.exitCode = 1; });
