-- Society source classification is independent of acquisition source and status tags.
-- The migration creates structure only; it does not classify or change existing rows.
CREATE TABLE IF NOT EXISTS crm.society_source_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  tag_key text NOT NULL CHECK (tag_key IN ('sui_gas_housing_society', 'bahria_town_lahore')),
  dataset_key text GENERATED ALWAYS AS (
    CASE tag_key WHEN 'sui_gas_housing_society' THEN 'sui_gas_register'
                 WHEN 'bahria_town_lahore' THEN 'btl_lahore_register' END
  ) STORED,
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT society_source_tags_workspace_key UNIQUE(workspace_id, tag_key),
  CONSTRAINT society_source_tags_workspace_id UNIQUE(workspace_id, id),
  CONSTRAINT society_source_tags_dataset_identity UNIQUE(workspace_id, id, dataset_key)
);

-- Existing batches remain unclassified until their source has been verified.
-- A batch source is the canonical value used by all of its classifications.
ALTER TABLE crm.lead_bank_import_batches
  ADD COLUMN IF NOT EXISTS source_dataset_key text
  CHECK (source_dataset_key IN ('sui_gas_register', 'btl_lahore_register'));
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_bank_batch_source_identity
  ON crm.lead_bank_import_batches(workspace_id, id, source_dataset_key);

-- Composite references prohibit associations across workspaces or import batches.
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_bank_record_source_identity
  ON crm.lead_bank_records(workspace_id, id, import_batch_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_workspace_source_identity
  ON crm.users(workspace_id, id);

CREATE TABLE IF NOT EXISTS crm.lead_bank_source_classifications (
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  lead_bank_record_id uuid NOT NULL,
  import_batch_id uuid NOT NULL,
  source_tag_id uuid NOT NULL,
  dataset_key text NOT NULL CHECK (dataset_key IN ('sui_gas_register', 'btl_lahore_register')),
  source_category text,
  mapping_version text NOT NULL CHECK (char_length(btrim(mapping_version)) BETWEEN 1 AND 100),
  classified_at timestamptz NOT NULL DEFAULT now(),
  classified_by uuid,
  PRIMARY KEY(workspace_id, lead_bank_record_id),
  FOREIGN KEY(workspace_id, lead_bank_record_id, import_batch_id)
    REFERENCES crm.lead_bank_records(workspace_id, id, import_batch_id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id, import_batch_id, dataset_key)
    REFERENCES crm.lead_bank_import_batches(workspace_id, id, source_dataset_key) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id, source_tag_id, dataset_key)
    REFERENCES crm.society_source_tags(workspace_id, id, dataset_key) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id, classified_by)
    REFERENCES crm.users(workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_bank_source_classification_tag
  ON crm.lead_bank_source_classifications(workspace_id, source_tag_id, lead_bank_record_id);
