-- Disposable QA only. Proves the actual SQL function enforces source and
-- team scope; all test writes are rolled back, including synthetic phones.
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
  w constant uuid := '10000000-0000-0000-0000-000000000001';
  admin constant uuid := '50000000-0000-0000-0000-000000000001';
  manager constant uuid := '50000000-0000-0000-0000-000000000002';
  own_agent constant uuid := '50000000-0000-0000-0000-000000000003';
  other_agent constant uuid := '50000000-0000-0000-0000-000000000004';
  sui constant uuid := '40000000-0000-0000-0000-000000000002';
  review constant uuid := '40000000-0000-0000-0000-000000000003';
  bahria constant uuid := '40000000-0000-0000-0000-000000000005';
  result jsonb;
  rerun jsonb;
BEGIN
  IF current_database() <> 'source_freeze_qa' OR current_user <> 'qa_admin' OR (SELECT count(*) FROM crm.lead_bank_source_classifications WHERE workspace_id=w) <> 6 OR NOT EXISTS(SELECT 1 FROM crm.workspaces WHERE id=w AND legacy_id='source-freeze-qa') THEN
    RAISE EXCEPTION 'QA_SYNTHETIC_FIXTURE_REQUIRED';
  END IF;
  INSERT INTO crm.lead_statuses(workspace_id,name,slug,is_default,is_active) VALUES(w,'New','new',true,true)
    ON CONFLICT(workspace_id,slug) DO UPDATE SET is_active=true;
  INSERT INTO crm.lead_bank_phones(workspace_id,lead_bank_record_id,source_field,raw_number,normalized_e164,validation_status,searchable,is_primary) VALUES
    (w,sui,'mobile','+12025550101','+12025550101','valid',true,true),
    (w,bahria,'mobile','+12025550102','+12025550102','valid',true,true);

  BEGIN
    PERFORM crm.assign_lead_bank_record(w,sui,manager,own_agent,'qa-wrong-source',repeat('a',64),1,NULL,false,'bahria_town_lahore');
    RAISE EXCEPTION 'QA_WRONG_SOURCE_WAS_ALLOWED';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'LEAD_BANK_SOURCE_MISMATCH' THEN RAISE; END IF; END;
  BEGIN
    PERFORM crm.assign_lead_bank_count(w,manager,other_agent,1,'qa-wrong-team','sui_gas_housing_society');
    RAISE EXCEPTION 'QA_WRONG_TEAM_WAS_ALLOWED';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'LEAD_BANK_ASSIGN_FORBIDDEN' THEN RAISE; END IF; END;
  BEGIN
    PERFORM crm.assign_lead_bank_count(w,manager,own_agent,1,'qa-no-source');
    RAISE EXCEPTION 'QA_MISSING_SOURCE_WAS_ALLOWED';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'LEAD_BANK_SOURCE_REQUIRED' THEN RAISE; END IF; END;
  BEGIN
    PERFORM crm.assign_lead_bank_record(w,review,manager,own_agent,'qa-review-row',repeat('b',64),1,NULL,false,'sui_gas_housing_society');
    RAISE EXCEPTION 'QA_REVIEW_ROW_WAS_ASSIGNED';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'LEAD_BANK_RECORD_NOT_AVAILABLE' THEN RAISE; END IF; END;
  BEGIN
    PERFORM crm.assign_lead_bank_count(w,manager,own_agent,2,'qa-insufficient','sui_gas_housing_society');
    RAISE EXCEPTION 'QA_OTHER_SOURCE_WAS_ALLOCATED';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'LEAD_BANK_INSUFFICIENT_SAFE_INVENTORY' THEN RAISE; END IF; END;

  result := crm.assign_lead_bank_count(w,manager,own_agent,1,'qa-manager-own','sui_gas_housing_society');
  IF result->>'assignedCount' IS DISTINCT FROM '1' OR result->>'sourceTagKey' IS DISTINCT FROM 'sui_gas_housing_society' THEN RAISE EXCEPTION 'QA_MANAGER_OWN_ASSIGN_FAILED'; END IF;
  rerun := crm.assign_lead_bank_count(w,manager,own_agent,1,'qa-manager-own','sui_gas_housing_society');
  IF result IS DISTINCT FROM rerun THEN RAISE EXCEPTION 'QA_ASSIGN_REPLAY_FAILED'; END IF;
  result := crm.assign_lead_bank_count(w,admin,other_agent,1,'qa-admin-other','bahria_town_lahore');
  IF result->>'assignedCount' IS DISTINCT FROM '1' OR result->>'sourceTagKey' IS DISTINCT FROM 'bahria_town_lahore' THEN RAISE EXCEPTION 'QA_ADMIN_CROSS_TEAM_ASSIGN_FAILED'; END IF;

  IF (SELECT count(*) FROM crm.lead_bank_records r JOIN crm.leads l ON l.id=r.crm_lead_id AND l.workspace_id=r.workspace_id
      JOIN crm.lead_bank_source_classifications c ON c.lead_bank_record_id=r.id AND c.workspace_id=r.workspace_id
      JOIN crm.society_source_tags t ON t.id=c.source_tag_id AND t.workspace_id=c.workspace_id
      WHERE r.workspace_id=w AND r.state='claimed' AND ((r.id=sui AND l.assigned_agent_id=own_agent AND t.tag_key='sui_gas_housing_society') OR (r.id=bahria AND l.assigned_agent_id=other_agent AND t.tag_key='bahria_town_lahore'))) <> 2 THEN
    RAISE EXCEPTION 'QA_ASSIGNED_LEAD_SOURCE_LINK_FAILED';
  END IF;
  IF (SELECT count(*) FROM crm.lead_bank_records WHERE workspace_id=w AND state='quarantined' AND qa_status='review') <> 2 THEN RAISE EXCEPTION 'QA_REVIEW_STATE_CHANGED'; END IF;
  RAISE NOTICE 'SYNTHETIC SOURCE ASSIGNMENT CHECKS PASSED: 5 rejections, 2 positive assignments, replay and linked lead tags';
END $$;
ROLLBACK;
DO $$ BEGIN IF (SELECT count(*) FROM crm.lead_bank_records WHERE workspace_id='10000000-0000-0000-0000-000000000001' AND state='available') <> 2 THEN RAISE EXCEPTION 'QA_ROLLBACK_FAILED'; END IF; RAISE NOTICE 'QA_ROLLBACK_PASSED'; END $$;
