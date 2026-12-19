-- Durable idempotency receipts for Follow-up mutations. A receipt is scoped to
-- the workspace, actor, command type, and client-provided idempotency key so a
-- lost HTTP response can be replayed without repeating CRM side effects.
CREATE TABLE IF NOT EXISTS crm.follow_up_command_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  follow_up_id uuid NOT NULL REFERENCES crm.follow_ups(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES crm.users(id) ON DELETE RESTRICT,
  command_type text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  response_status integer,
  response_body jsonb,
  replay_count integer NOT NULL DEFAULT 0,
  last_replayed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT follow_up_command_receipts_command_type_check
    CHECK (char_length(command_type) BETWEEN 1 AND 80),
  CONSTRAINT follow_up_command_receipts_idempotency_key_check
    CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  CONSTRAINT follow_up_command_receipts_request_hash_check
    CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT follow_up_command_receipts_status_check
    CHECK (status IN ('pending', 'completed')),
  CONSTRAINT follow_up_command_receipts_response_status_check
    CHECK (response_status IS NULL OR response_status BETWEEN 100 AND 599),
  CONSTRAINT follow_up_command_receipts_replay_count_check
    CHECK (replay_count >= 0),
  CONSTRAINT follow_up_command_receipts_completion_check
    CHECK (
      (status = 'pending' AND completed_at IS NULL AND response_status IS NULL AND response_body IS NULL)
      OR
      (status = 'completed' AND completed_at IS NOT NULL AND response_status IS NOT NULL AND response_body IS NOT NULL)
    ),
  CONSTRAINT follow_up_command_receipts_idempotency_unique
    UNIQUE (workspace_id, actor_user_id, command_type, idempotency_key)
);

CREATE INDEX IF NOT EXISTS follow_up_command_receipts_follow_up_idx
  ON crm.follow_up_command_receipts (workspace_id, follow_up_id, created_at DESC);

CREATE INDEX IF NOT EXISTS follow_up_command_receipts_created_at_idx
  ON crm.follow_up_command_receipts (created_at);

COMMENT ON TABLE crm.follow_up_command_receipts IS
  'Idempotency receipts for Follow-up commands; completed responses are replayed without repeating side effects.';
COMMENT ON COLUMN crm.follow_up_command_receipts.request_hash IS
  'Lowercase SHA-256 of the canonical command request body.';
COMMENT ON COLUMN crm.follow_up_command_receipts.response_body IS
  'Previously committed API response returned for a matching idempotent replay.';

