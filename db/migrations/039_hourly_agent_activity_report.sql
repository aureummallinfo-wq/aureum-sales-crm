CREATE INDEX IF NOT EXISTS idx_crm_lead_activities_hourly_report
  ON crm.lead_activities (created_at, actor_user_id, lead_id);
