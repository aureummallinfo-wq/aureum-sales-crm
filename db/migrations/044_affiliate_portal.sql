-- Affiliate (sales partner) portal.
-- Partners are external real-estate firms that refer clients to Aureum. Each
-- partner gets its own portal login (affiliate_manager / affiliate_associate)
-- and only ever sees records linked to its own affiliate row. Aureum staff
-- manage every partner from the admin Affiliates screens.

ALTER TABLE crm.users DROP CONSTRAINT IF EXISTS users_role_key_check;
ALTER TABLE crm.users ADD CONSTRAINT users_role_key_check CHECK (role_key IN ('super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager', 'affiliate_manager', 'affiliate_associate'));
ALTER TABLE crm.user_invites DROP CONSTRAINT IF EXISTS user_invites_role_key_check;
ALTER TABLE crm.user_invites ADD CONSTRAINT user_invites_role_key_check CHECK (role_key IN ('super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager', 'affiliate_manager', 'affiliate_associate'));

CREATE TABLE IF NOT EXISTS crm.affiliates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  category text NOT NULL DEFAULT 'Active partner' CHECK (category IN ('Top seller', 'Active partner', 'Inactive')),
  is_existing_partner boolean NOT NULL DEFAULT true,
  office_location text,
  team_size integer CHECK (team_size IS NULL OR team_size >= 0),
  active_sellers integer CHECK (active_sellers IS NULL OR active_sellers >= 0),
  rebate_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (rebate_percent >= 0 AND rebate_percent <= 100),
  budget_status text NOT NULL DEFAULT 'Non allocated' CHECK (budget_status IN ('Allocated', 'Non allocated', 'Required')),
  budget_amount numeric(14,2) CHECK (budget_amount IS NULL OR budget_amount >= 0),
  contact_name text,
  contact_phone text,
  contact_email text,
  notes text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_affiliates_workspace_name ON crm.affiliates (workspace_id, lower(name));

CREATE TABLE IF NOT EXISTS crm.affiliate_members (
  user_id uuid PRIMARY KEY REFERENCES crm.users(id) ON DELETE CASCADE,
  affiliate_id uuid NOT NULL REFERENCES crm.affiliates(id) ON DELETE CASCADE,
  member_role text NOT NULL CHECK (member_role IN ('manager', 'associate')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_affiliate_members_affiliate ON crm.affiliate_members (affiliate_id);

CREATE TABLE IF NOT EXISTS crm.affiliate_deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  affiliate_id uuid NOT NULL REFERENCES crm.affiliates(id) ON DELETE CASCADE,
  client_name text NOT NULL CHECK (char_length(btrim(client_name)) BETWEEN 1 AND 160),
  client_phone text,
  property_type text,
  unit_ref text,
  amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  stage text NOT NULL DEFAULT 'Referred' CHECK (stage IN ('Referred', 'Site visit', 'Negotiation', 'Booking', 'Documentation', 'Won', 'Lost')),
  rebate_percent numeric(5,2) CHECK (rebate_percent IS NULL OR (rebate_percent >= 0 AND rebate_percent <= 100)),
  rebate_status text NOT NULL DEFAULT 'Pending' CHECK (rebate_status IN ('Pending', 'Cleared')),
  rebate_cleared_at timestamptz,
  notes text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_affiliate_deals_affiliate ON crm.affiliate_deals (workspace_id, affiliate_id, stage);

CREATE TABLE IF NOT EXISTS crm.affiliate_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  affiliate_id uuid NOT NULL REFERENCES crm.affiliates(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 160),
  phone text,
  interest text,
  status text NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Contacted', 'Visit scheduled', 'Negotiation', 'Converted', 'Not interested')),
  client_type text NOT NULL DEFAULT 'New client' CHECK (client_type IN ('New client', 'Existing client')),
  notes text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_affiliate_leads_affiliate ON crm.affiliate_leads (workspace_id, affiliate_id, created_at DESC);

CREATE TABLE IF NOT EXISTS crm.affiliate_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  affiliate_id uuid NOT NULL REFERENCES crm.affiliates(id) ON DELETE CASCADE,
  client_name text NOT NULL CHECK (char_length(btrim(client_name)) BETWEEN 1 AND 160),
  visit_at timestamptz NOT NULL,
  visit_type text NOT NULL DEFAULT 'Site visit' CHECK (visit_type IN ('Site visit', 'Office meeting', 'Virtual tour')),
  status text NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'Completed', 'Cancelled', 'No-show')),
  notes text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_affiliate_visits_affiliate ON crm.affiliate_visits (workspace_id, affiliate_id, visit_at DESC);

CREATE TABLE IF NOT EXISTS crm.affiliate_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  affiliate_id uuid NOT NULL REFERENCES crm.affiliates(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  category text NOT NULL DEFAULT 'Other' CHECK (category IN ('Agreement', 'MoU', 'Commission letter', 'ID document', 'Other')),
  url text CHECK (url IS NULL OR url ~* '^https://'),
  notes text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_affiliate_documents_affiliate ON crm.affiliate_documents (workspace_id, affiliate_id, created_at DESC);

-- Register the current partner roster once per workspace. Partners repeated in
-- the source list are the top sellers.
INSERT INTO crm.affiliates (workspace_id, name, category)
SELECT w.id, roster.name, roster.category
FROM crm.workspaces w
CROSS JOIN (VALUES
  ('Emarat developers', 'Active partner'),
  ('New Hira Estate', 'Active partner'),
  ('CDB properties', 'Active partner'),
  ('Athar Associates', 'Active partner'),
  ('AM Elite', 'Active partner'),
  ('PPS', 'Active partner'),
  ('Virtual king properties', 'Active partner'),
  ('Ajmair group', 'Active partner'),
  ('Al anza associates', 'Active partner'),
  ('Fetch group', 'Active partner'),
  ('Kashaan associates', 'Active partner'),
  ('Al aqeeq realtors', 'Active partner'),
  ('Ahmed Properties', 'Active partner'),
  ('Lumen Reality', 'Active partner'),
  ('Desire Associates', 'Active partner'),
  ('Raqbah', 'Active partner'),
  ('Invest with naveed', 'Active partner'),
  ('PPL', 'Active partner'),
  ('Afzal Estate', 'Active partner'),
  ('ALV', 'Top seller'),
  ('Trivon', 'Active partner'),
  ('NM Holdings', 'Top seller'),
  ('Growmore', 'Top seller'),
  ('Ali Holdings', 'Active partner'),
  ('Property Finders', 'Top seller'),
  ('Umpire', 'Top seller'),
  ('Sannan Marketing', 'Active partner'),
  ('MR Holdings', 'Top seller'),
  ('Amin Construstion', 'Active partner'),
  ('Team Vertical', 'Top seller'),
  ('21st Smart', 'Active partner'),
  ('Home on', 'Active partner'),
  ('Ns Estate', 'Top seller'),
  ('Rising Estate', 'Top seller'),
  ('Corner Brick', 'Active partner'),
  ('Property Innovaters', 'Active partner'),
  ('TOC', 'Active partner'),
  ('Friends Associates', 'Active partner'),
  ('3B', 'Active partner'),
  ('Geneon', 'Active partner'),
  ('Data Estate', 'Active partner'),
  ('Eagle Group', 'Active partner'),
  ('Tameer Land', 'Active partner'),
  ('QA Properties', 'Active partner'),
  ('Hello Lands', 'Active partner'),
  ('Property Wise', 'Active partner'),
  ('Titanium Ahsan SB', 'Active partner'),
  ('MHA', 'Active partner'),
  ('Asset reality', 'Active partner'),
  ('HRU', 'Active partner'),
  ('MA Holdings', 'Active partner'),
  ('Hujraat', 'Active partner'),
  ('AM Signature Marketing', 'Active partner'),
  ('Ban e Hanfi', 'Active partner'),
  ('Vertical empire', 'Active partner'),
  ('Sky rise', 'Active partner'),
  ('Pakistan Property Consultants', 'Active partner'),
  ('Annex Marketing', 'Active partner'),
  ('ARS properties', 'Active partner'),
  ('Right Living', 'Active partner'),
  ('3star Properties', 'Active partner'),
  ('Signature Land', 'Active partner'),
  ('Ismail Properties', 'Active partner'),
  ('Waqar Associates', 'Active partner'),
  ('Faizan Estate', 'Active partner'),
  ('Malik n Malik Estate', 'Active partner'),
  ('Property inn', 'Active partner'),
  ('World View Marketing', 'Active partner'),
  ('Real Max', 'Active partner'),
  ('Property walay', 'Active partner'),
  ('Land Holders', 'Active partner'),
  ('Trust Real Estate', 'Active partner'),
  ('Square Feet Real', 'Active partner'),
  ('Asas Properties', 'Active partner'),
  ('Burj Properties', 'Active partner'),
  ('Apple Properties', 'Active partner'),
  ('Build Co', 'Active partner'),
  ('Jaga Walay', 'Active partner'),
  ('GPN', 'Active partner'),
  ('Amjad Associates', 'Active partner'),
  ('Earth Links', 'Active partner'),
  ('Sky Realtors', 'Active partner'),
  ('WVM', 'Active partner'),
  ('Bin Yaqoob Holdings', 'Active partner')
) AS roster(name, category)
ON CONFLICT (workspace_id, lower(name)) DO NOTHING;
