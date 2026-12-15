'use strict';
// Affiliate (sales partner) portal.
//
// Partners are external real-estate firms that refer clients to Aureum.
// Aureum staff manage every partner through /api/affiliates. A partner's own
// users (affiliate_manager / affiliate_associate) sign in with the normal CRM
// login but are confined to /api/my-affiliate, which is always scoped to the
// single affiliate their account belongs to.
const crypto = require('node:crypto');
const roster = require('./affiliate-roster.json');

const AFFILIATE_ROLES = Object.freeze(['affiliate_manager', 'affiliate_associate']);
const ADMIN_ROLES = Object.freeze(['super_admin', 'sales_manager', 'project_manager']);
const CATEGORIES = Object.freeze(['Top seller', 'Active partner', 'Inactive']);
const BUDGET_STATUSES = Object.freeze(['Allocated', 'Non allocated', 'Required']);
const DEAL_STAGES = Object.freeze(['Referred', 'Site visit', 'Negotiation', 'Booking', 'Documentation', 'Won', 'Lost']);
const LEAD_STATUSES = Object.freeze(['New', 'Contacted', 'Visit scheduled', 'Negotiation', 'Converted', 'Not interested']);
const CLIENT_TYPES = Object.freeze(['New client', 'Existing client']);
const VISIT_TYPES = Object.freeze(['Site visit', 'Office meeting', 'Virtual tour']);
const VISIT_STATUSES = Object.freeze(['Scheduled', 'Completed', 'Cancelled', 'No-show']);
const DOCUMENT_CATEGORIES = Object.freeze(['Agreement', 'MoU', 'Commission letter', 'ID document', 'Other']);

// Paths an affiliate account may call outside /api/my-affiliate. Everything
// else in the CRM (leads, customers, reports, users...) is closed to partners.
const AFFILIATE_SHARED_PATHS = Object.freeze([
  '/api/account/me', '/api/account/me/profile', '/api/account/change-password', '/api/account/force-change-password',
  '/api/presence/heartbeat', '/api/notifications', '/api/notifications/read-all'
]);

function isAffiliateRole(role) { return AFFILIATE_ROLES.includes(String(role || '').trim().toLowerCase()); }
function isAffiliatePath(pathname) {
  return pathname === '/api/affiliates' || pathname.startsWith('/api/affiliates/') || pathname === '/api/my-affiliate' || pathname.startsWith('/api/my-affiliate/');
}
function affiliateMayCall(pathname, method = 'GET') { return isAffiliatePath(pathname) || (method === 'GET' && pathname === '/api/settings/customer-statuses') || pathname.startsWith('/api/auth/') || pathname.startsWith('/api/account/preferences/') || AFFILIATE_SHARED_PATHS.includes(pathname); }

// ---------------------------------------------------------------- validation
class ValidationError extends Error { constructor(message) { super(message); this.status = 422; } }
const text = (max = 500) => value => {
  if (value === undefined || value === null) return null;
  const result = String(value).trim();
  if (result.length > max) throw new ValidationError(`Keep text under ${max} characters.`);
  return result || null;
};
const required = (label, max = 160) => value => {
  const result = text(max)(value);
  if (!result) throw new ValidationError(`${label} is required.`);
  return result;
};
const oneOf = (label, list) => value => {
  if (value === undefined || value === null || value === '') return undefined;
  const match = list.find(item => item.toLowerCase() === String(value).trim().toLowerCase());
  if (!match) throw new ValidationError(`${label} must be one of: ${list.join(', ')}.`);
  return match;
};
const number = (label, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) => value => {
  if (value === undefined || value === null || value === '') return null;
  const result = Number(value);
  if (!Number.isFinite(result) || result < min || result > max || (integer && !Number.isInteger(result))) throw new ValidationError(`${label} must be a number between ${min} and ${max}.`);
  return result;
};
const phone = value => {
  const result = text(40)(value);
  if (result && !/^[+\d][\d\s()-]{5,}$/.test(result)) throw new ValidationError('Enter a valid phone number.');
  return result;
};
const email = value => {
  const result = text(200)(value);
  if (result && !/^\S+@\S+\.\S+$/.test(result)) throw new ValidationError('Enter a valid email address.');
  return result ? result.toLowerCase() : null;
};
const isoDate = label => value => {
  const result = text(40)(value);
  if (!result || Number.isNaN(new Date(result).getTime())) throw new ValidationError(`${label} needs a valid date and time.`);
  return new Date(result).toISOString();
};
const httpsUrl = value => {
  const result = text(1000)(value);
  if (result && !/^https:\/\//i.test(result)) throw new ValidationError('Document links must start with https://');
  return result;
};

const SCHEMAS = {
  affiliates: {
    name: required('Partner name'), category: oneOf('Category', CATEGORIES), is_existing_partner: value => value === undefined ? undefined : value === true || value === 'true' || value === 'on' || value === 'existing',
    office_location: text(200), team_size: number('Team size', { max: 100000, integer: true }), active_sellers: number('Active sellers', { max: 100000, integer: true }),
    rebate_percent: number('Rebate %', { max: 100 }), budget_status: oneOf('Budget', BUDGET_STATUSES), budget_amount: number('Budget amount', { max: 1e12 }),
    contact_name: text(160), contact_phone: phone, contact_email: email, notes: text(2000)
  },
  deals: {
    client_name: required('Client name'), client_phone: phone, property_type: text(120), unit_ref: text(120), amount: number('Deal value', { max: 1e12 }),
    stage: oneOf('Stage', DEAL_STAGES), rebate_percent: number('Rebate %', { max: 100 }), rebate_status: oneOf('Rebate status', ['Pending', 'Cleared']), notes: text(2000)
  },
  leads: {
    full_name: required('Client full name'), phone, interest: text(200), status: oneOf('Status', LEAD_STATUSES), client_type: oneOf('Client type', CLIENT_TYPES), notes: text(2000)
  },
  visits: {
    client_name: required('Client name'), visit_at: isoDate('Visit'), visit_type: oneOf('Visit type', VISIT_TYPES), status: oneOf('Status', VISIT_STATUSES), notes: text(2000)
  },
  documents: {
    title: required('Document title', 200), category: oneOf('Category', DOCUMENT_CATEGORIES), url: httpsUrl, notes: text(2000)
  }
};
const RECORD_KINDS = Object.freeze(['deals', 'leads', 'visits', 'documents']);
// Mirrors the column defaults in 044_affiliate_portal.sql so both stores agree.
const DEFAULTS = {
  affiliates: { category: 'Active partner', is_existing_partner: true, rebate_percent: 0, budget_status: 'Non allocated' },
  deals: { amount: 0, stage: 'Referred', rebate_percent: null, rebate_status: 'Pending' },
  leads: { status: 'New', client_type: 'New client' },
  visits: { visit_type: 'Site visit', status: 'Scheduled' },
  documents: { category: 'Other' }
};

function clean(kind, input, { partial = false, allowed } = {}) {
  const schema = SCHEMAS[kind];
  const output = {};
  for (const [field, validate] of Object.entries(schema)) {
    if (allowed && !allowed.includes(field)) continue;
    if (partial && !(field in (input || {}))) continue;
    const value = validate(input?.[field]);
    if (value !== undefined) output[field] = value;
  }
  if (partial && !Object.keys(output).length) throw new ValidationError('Nothing to update.');
  // Columns that are NOT NULL fall back to their default when cleared.
  if (kind === 'affiliates' && output.rebate_percent === null) output.rebate_percent = 0;
  if (kind === 'deals' && output.amount === null) output.amount = 0;
  if (!partial) for (const [field, value] of Object.entries(DEFAULTS[kind] || {})) if (output[field] === undefined || output[field] === null) output[field] = value;
  return output;
}

// ---------------------------------------------------------------- views
function maskPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return null;
  return `••••• ${digits.slice(-5)}`;
}
function money(value) { return Math.round(Number(value || 0) * 100) / 100; }
function dealRebate(deal, affiliate) {
  const percent = deal.rebate_percent === null || deal.rebate_percent === undefined ? Number(affiliate?.rebate_percent || 0) : Number(deal.rebate_percent);
  return money(Number(deal.amount || 0) * percent / 100);
}
function kpisFor(affiliate, deals = [], leads = [], visits = []) {
  const won = deals.filter(deal => deal.stage === 'Won');
  const stageCounts = Object.fromEntries(DEAL_STAGES.map(stage => [stage, 0]));
  deals.forEach(deal => { stageCounts[deal.stage] = (stageCounts[deal.stage] || 0) + 1; });
  const now = Date.now();
  return {
    revenue: money(won.reduce((sum, deal) => sum + Number(deal.amount || 0), 0)),
    sales_count: won.length,
    types_sold: [...new Set(won.map(deal => deal.property_type).filter(Boolean))],
    active_deals: deals.filter(deal => !['Won', 'Lost'].includes(deal.stage)).length,
    pipeline_value: money(deals.filter(deal => !['Won', 'Lost'].includes(deal.stage)).reduce((sum, deal) => sum + Number(deal.amount || 0), 0)),
    rebate_cleared: money(won.filter(deal => deal.rebate_status === 'Cleared').reduce((sum, deal) => sum + dealRebate(deal, affiliate), 0)),
    rebate_pending: money(won.filter(deal => deal.rebate_status !== 'Cleared').reduce((sum, deal) => sum + dealRebate(deal, affiliate), 0)),
    pipeline_by_stage: stageCounts,
    leads_count: leads.length,
    upcoming_visits: visits.filter(visit => visit.status === 'Scheduled' && new Date(visit.visit_at).getTime() >= now).length
  };
}
function recordView(kind, record, affiliate, { partnerView }) {
  const view = { ...record };
  delete view.workspace_id;
  if (kind === 'deals') {
    view.rebate_amount = view.stage === 'Won' ? dealRebate(record, affiliate) : 0;
    view.effective_rebate_percent = record.rebate_percent === null || record.rebate_percent === undefined ? Number(affiliate?.rebate_percent || 0) : Number(record.rebate_percent);
    if (partnerView) view.client_phone = maskPhone(record.client_phone);
  }
  if (kind === 'leads' && partnerView) view.phone = maskPhone(record.phone);
  for (const key of ['amount', 'rebate_percent', 'team_size']) if (view[key] !== null && view[key] !== undefined) view[key] = Number(view[key]);
  return view;
}
function affiliateView(affiliate) {
  if (!affiliate) return null;
  const view = { ...affiliate };
  delete view.workspace_id;
  for (const key of ['rebate_percent', 'budget_amount']) if (view[key] !== null && view[key] !== undefined) view[key] = Number(view[key]);
  return view;
}

// ---------------------------------------------------------------- stores
function createMemoryAffiliateStore({ users, passwordHash, seedDemo = true } = {}) {
  const now = () => new Date().toISOString();
  const affiliates = roster.map(([name, category], index) => ({ id: `aff_${String(index + 1).padStart(3, '0')}`, name, category, is_existing_partner: true, office_location: null, team_size: null, active_sellers: null, rebate_percent: 2, budget_status: 'Non allocated', budget_amount: null, contact_name: null, contact_phone: null, contact_email: null, notes: null, created_at: '2026-12-01T09:00:00.000Z', updated_at: '2026-12-01T09:00:00.000Z' }));
  const records = { deals: [], leads: [], visits: [], documents: [] };
  const members = [];
  if (seedDemo) {
    const emarat = affiliates[0];
    Object.assign(emarat, { office_location: 'DHA Phase 6, Lahore', team_size: 12, active_sellers: 8, rebate_percent: 2.5, budget_status: 'Allocated', budget_amount: 5000000, contact_name: 'Emarat Sales Desk', contact_phone: '03001110001', contact_email: 'partners@emarat.test' });
    const day = 86400000;
    const at = offset => new Date(Date.now() + offset * day).toISOString();
    [['Bilal Ahmed', '03214455667', '1 Bed Apartment', 'APT-1204', 18500000, 'Won', 'Cleared'], ['Hina Tariq', '03007788990', 'Commercial Shop', 'SHP-G12', 42000000, 'Won', 'Pending'], ['Usman Javed', '03335566778', '2 Bed Apartment', 'APT-0907', 26000000, 'Negotiation', 'Pending'], ['Sana Iqbal', '03451122334', 'Corporate Office', 'OFF-0304', 61000000, 'Site visit', 'Pending'], ['Kamran Ali', '03019988776', 'Studio Apartment', '', 12500000, 'Referred', 'Pending']]
      .forEach(([client_name, client_phone, property_type, unit_ref, amount, stage, rebate_status], index) => records.deals.push({ id: `affdeal_${index + 1}`, affiliate_id: emarat.id, client_name, client_phone, property_type, unit_ref: unit_ref || null, amount, stage, rebate_percent: null, rebate_status, rebate_cleared_at: rebate_status === 'Cleared' ? at(-5) : null, notes: null, created_at: at(-20 + index), updated_at: at(-10 + index) }));
    [['Ayesha Khan', '03123456789', '2 Bed Apartment', 'New', 'New client'], ['Faisal Mehmood', '03216549870', 'Commercial Shop', 'Contacted', 'New client'], ['Rabia Saleem', '03009876543', 'Corporate Office', 'Visit scheduled', 'Existing client']]
      .forEach(([full_name, phoneNumber, interest, status, client_type], index) => records.leads.push({ id: `afflead_${index + 1}`, affiliate_id: emarat.id, full_name, phone: phoneNumber, interest, status, client_type, notes: null, created_at: at(-6 + index), updated_at: at(-6 + index) }));
    [['Rabia Saleem', at(2), 'Site visit', 'Scheduled', 'Show corporate floors 3-5.'], ['Sana Iqbal', at(-3), 'Office meeting', 'Completed', 'Discussed payment plan.']]
      .forEach(([client_name, visit_at, visit_type, status, notes], index) => records.visits.push({ id: `affvisit_${index + 1}`, affiliate_id: emarat.id, client_name, visit_at, visit_type, status, notes, created_at: at(-7), updated_at: at(-7) }));
    [['Sales partner agreement 2026', 'Agreement', 'https://example.com/emarat-agreement.pdf'], ['Commission letter - Q4', 'Commission letter', null], ['Partner MoU', 'MoU', null]]
      .forEach(([title, category, url], index) => records.documents.push({ id: `affdoc_${index + 1}`, affiliate_id: emarat.id, title, category, url, notes: null, created_at: at(-30 + index) }));
    for (const [id, full_name, emailAddress, role, password] of [['usr_aff_001', 'Emarat Partner Manager', 'partner@emarat.test', 'affiliate_manager', 'Partner@123'], ['usr_aff_002', 'Emarat Associate', 'associate@emarat.test', 'affiliate_associate', 'Associate@123']]) {
      if (users && passwordHash && !users.some(user => user.id === id)) users.push({ id, full_name, email: emailAddress, phone: '', password_hash: passwordHash(password), role, team_id: null, status: 'active', created_at: '2026-12-01T09:00:00.000Z', updated_at: '2026-12-01T09:00:00.000Z' });
      members.push({ user_id: id, affiliate_id: emarat.id, member_role: role === 'affiliate_manager' ? 'manager' : 'associate', created_at: '2026-12-01T09:00:00.000Z' });
    }
  }
  return {
    async listAffiliates() { return affiliates.map(item => ({ ...item })); },
    async getAffiliate(_workspace, id) { const found = affiliates.find(item => item.id === id); return found ? { ...found } : null; },
    async createAffiliate(_workspace, input) {
      if (affiliates.some(item => item.name.toLowerCase() === input.name.toLowerCase())) { const error = new Error('A partner with this name already exists.'); error.status = 409; throw error; }
      const created = { id: `aff_${crypto.randomUUID().slice(0, 8)}`, category: 'Active partner', is_existing_partner: true, office_location: null, team_size: null, active_sellers: null, rebate_percent: 0, budget_status: 'Non allocated', budget_amount: null, contact_name: null, contact_phone: null, contact_email: null, notes: null, ...input, created_at: now(), updated_at: now() };
      affiliates.push(created); return { ...created };
    },
    async updateAffiliate(_workspace, id, patch) {
      const found = affiliates.find(item => item.id === id); if (!found) return null;
      if (patch.name && affiliates.some(item => item.id !== id && item.name.toLowerCase() === patch.name.toLowerCase())) { const error = new Error('A partner with this name already exists.'); error.status = 409; throw error; }
      Object.assign(found, patch, { updated_at: now() }); return { ...found };
    },
    async membershipForUser(_workspace, userKey) { return members.find(item => item.user_id === userKey) || null; },
    async listMembers(_workspace, affiliateId) {
      return members.filter(item => item.affiliate_id === affiliateId).map(item => { const user = (users || []).find(candidate => candidate.id === item.user_id) || {}; return { user_id: item.user_id, member_role: item.member_role, full_name: user.full_name, email: user.email, phone: user.phone || null, status: user.status, last_login_at: user.last_login_at || null, created_at: item.created_at }; });
    },
    async addMember(_workspace, affiliateId, userKey, memberRole) { members.push({ user_id: userKey, affiliate_id: affiliateId, member_role: memberRole, created_at: now() }); },
    async listRecords(_workspace, kind, affiliateId) { return records[kind].filter(item => !affiliateId || item.affiliate_id === affiliateId).map(item => ({ ...item })).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); },
    async createRecord(_workspace, kind, affiliateId, input) {
      const created = { id: `aff${kind.slice(0, -1)}_${crypto.randomUUID().slice(0, 8)}`, affiliate_id: affiliateId, ...input, created_at: now(), updated_at: now() };
      records[kind].push(created); return { ...created };
    },
    async updateRecord(_workspace, kind, affiliateId, id, patch) {
      const found = records[kind].find(item => item.id === id && item.affiliate_id === affiliateId); if (!found) return null;
      Object.assign(found, patch, { updated_at: now() }); return { ...found };
    }
  };
}

const TABLES = { deals: 'crm.affiliate_deals', leads: 'crm.affiliate_leads', visits: 'crm.affiliate_visits', documents: 'crm.affiliate_documents' };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createSqlAffiliateStore(sql) {
  const uuid = value => UUID_PATTERN.test(String(value || '')) ? String(value) : null;
  function insertParts(input, base) {
    const columns = Object.keys(base).concat(Object.keys(input));
    const values = Object.values(base).concat(Object.values(input));
    return { columns: columns.join(', '), placeholders: columns.map((_, index) => `$${index + 1}`).join(', '), values };
  }
  function updateParts(patch, startAt) {
    const columns = Object.keys(patch);
    return { assignments: columns.map((column, index) => `${column} = $${startAt + index}`).join(', '), values: Object.values(patch) };
  }
  const duplicate = error => { if (error?.code === '23505') { const conflict = new Error('A partner with this name already exists.'); conflict.status = 409; throw conflict; } throw error; };
  return {
    async listAffiliates(workspace) { return sql.query('SELECT * FROM crm.affiliates WHERE workspace_id = $1 ORDER BY lower(name)', [workspace]); },
    async getAffiliate(workspace, id) { if (!uuid(id)) return null; return (await sql.query('SELECT * FROM crm.affiliates WHERE workspace_id = $1 AND id = $2', [workspace, id]))[0] || null; },
    async createAffiliate(workspace, input, actorKey) {
      const { columns, placeholders, values } = insertParts(input, { workspace_id: workspace, created_by: uuid(actorKey) });
      try { return (await sql.query(`INSERT INTO crm.affiliates (${columns}) VALUES (${placeholders}) RETURNING *`, values))[0]; } catch (error) { return duplicate(error); }
    },
    async updateAffiliate(workspace, id, patch) {
      if (!uuid(id)) return null;
      const { assignments, values } = updateParts(patch, 3);
      try { return (await sql.query(`UPDATE crm.affiliates SET ${assignments}, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING *`, [workspace, id, ...values]))[0] || null; } catch (error) { return duplicate(error); }
    },
    async membershipForUser(workspace, userKey) {
      if (!uuid(userKey)) return null;
      return (await sql.query('SELECT m.user_id, m.affiliate_id, m.member_role FROM crm.affiliate_members m JOIN crm.affiliates a ON a.id = m.affiliate_id WHERE m.user_id = $1 AND a.workspace_id = $2', [userKey, workspace]))[0] || null;
    },
    async listMembers(workspace, affiliateId) {
      if (!uuid(affiliateId)) return [];
      return sql.query(`SELECT COALESCE(u.legacy_id, u.id::text) AS user_id, m.member_role, u.full_name, u.email, u.phone, u.status, u.last_login_at, m.created_at
        FROM crm.affiliate_members m JOIN crm.users u ON u.id = m.user_id JOIN crm.affiliates a ON a.id = m.affiliate_id
        WHERE a.workspace_id = $1 AND m.affiliate_id = $2 AND u.deleted_at IS NULL ORDER BY m.created_at`, [workspace, affiliateId]);
    },
    async addMember(_workspace, affiliateId, userKey, memberRole) { await sql.query('INSERT INTO crm.affiliate_members (user_id, affiliate_id, member_role) VALUES ($1, $2, $3)', [userKey, affiliateId, memberRole]); },
    async listRecords(workspace, kind, affiliateId) {
      const order = kind === 'visits' ? 'visit_at DESC' : 'created_at DESC';
      if (affiliateId) { if (!uuid(affiliateId)) return []; return sql.query(`SELECT * FROM ${TABLES[kind]} WHERE workspace_id = $1 AND affiliate_id = $2 ORDER BY ${order}`, [workspace, affiliateId]); }
      return sql.query(`SELECT * FROM ${TABLES[kind]} WHERE workspace_id = $1 ORDER BY ${order}`, [workspace]);
    },
    async createRecord(workspace, kind, affiliateId, input, actorKey) {
      const { columns, placeholders, values } = insertParts(input, { workspace_id: workspace, affiliate_id: affiliateId, created_by: uuid(actorKey) });
      return (await sql.query(`INSERT INTO ${TABLES[kind]} (${columns}) VALUES (${placeholders}) RETURNING *`, values))[0];
    },
    async updateRecord(workspace, kind, affiliateId, id, patch) {
      if (!uuid(id)) return null;
      const { assignments, values } = updateParts(patch, 4);
      const touch = kind === 'documents' ? '' : ', updated_at = now()';
      return (await sql.query(`UPDATE ${TABLES[kind]} SET ${assignments}${touch} WHERE workspace_id = $1 AND affiliate_id = $2 AND id = $3 RETURNING *`, [workspace, affiliateId, id, ...values]))[0] || null;
    }
  };
}

// ---------------------------------------------------------------- API
// createLogin(actor, { full_name, email, phone, password, role }) creates a CRM
// user for a partner and returns it ({ id, db_id? }).
function createAffiliateApi({ store, json, readBody, createLogin, passwordPolicySatisfied }) {
  const userKey = user => user.db_id || user.id;
  const forbid = res => json(res, 403, { error: 'Access denied — insufficient permission' });

  async function detail(workspace, affiliate, { partnerView }) {
    const [deals, leads, visits, members] = await Promise.all([
      store.listRecords(workspace, 'deals', affiliate.id), store.listRecords(workspace, 'leads', affiliate.id),
      store.listRecords(workspace, 'visits', affiliate.id), store.listMembers(workspace, affiliate.id)
    ]);
    return { ...affiliateView(affiliate), kpis: kpisFor(affiliate, deals, leads, visits), members };
  }

  async function listAll(workspace, params) {
    const [affiliates, deals, leads] = await Promise.all([store.listAffiliates(workspace), store.listRecords(workspace, 'deals', null), store.listRecords(workspace, 'leads', null)]);
    const byAffiliate = (rows, id) => rows.filter(row => row.affiliate_id === id);
    const query = String(params.get('q') || '').trim().toLowerCase();
    const category = String(params.get('category') || '').trim();
    const rows = affiliates.map(affiliate => ({ ...affiliateView(affiliate), kpis: kpisFor(affiliate, byAffiliate(deals, affiliate.id), byAffiliate(leads, affiliate.id)) }));
    const filtered = rows.filter(row => (!category || row.category === category) && (!query || [row.name, row.office_location, row.contact_name].some(value => String(value || '').toLowerCase().includes(query))));
    const summary = {
      total: rows.length,
      by_category: Object.fromEntries(CATEGORIES.map(name => [name, rows.filter(row => row.category === name).length])),
      revenue: money(rows.reduce((sum, row) => sum + row.kpis.revenue, 0)),
      sales_count: rows.reduce((sum, row) => sum + row.kpis.sales_count, 0),
      active_deals: rows.reduce((sum, row) => sum + row.kpis.active_deals, 0),
      rebate_cleared: money(rows.reduce((sum, row) => sum + row.kpis.rebate_cleared, 0)),
      rebate_pending: money(rows.reduce((sum, row) => sum + row.kpis.rebate_pending, 0))
    };
    return { data: filtered, summary };
  }

  async function createMember(req, res, workspace, actor, affiliate, { partnerManager }) {
    const body = await readBody(req);
    const role = partnerManager ? 'affiliate_associate' : (body.role === 'affiliate_associate' ? 'affiliate_associate' : 'affiliate_manager');
    const fullName = required('Full name')(body.full_name);
    const emailAddress = email(body.email);
    if (!emailAddress) throw new ValidationError('Email is required.');
    const password = String(body.password || '');
    if (passwordPolicySatisfied && !passwordPolicySatisfied(password)) throw new ValidationError('Password needs 8+ characters with upper and lower case letters, a number and a symbol.');
    const created = await createLogin(actor, { full_name: fullName, email: emailAddress, phone: phone(body.phone), password, role });
    await store.addMember(workspace, affiliate.id, userKey(created), role === 'affiliate_manager' ? 'manager' : 'associate');
    json(res, 201, { data: (await store.listMembers(workspace, affiliate.id)).find(member => member.email === emailAddress) || null });
  }

  // Partner users may add leads, visits and (managers) deals & documents, and
  // reschedule or cancel their own visits. Stages, rebates and lead statuses
  // are Aureum's decisions.
  const PARTNER_PATCH = { visits: ['visit_at', 'status', 'notes'] };
  const PARTNER_CREATE = { leads: ['affiliate_manager', 'affiliate_associate'], visits: ['affiliate_manager', 'affiliate_associate'], deals: ['affiliate_manager'], documents: ['affiliate_manager'] };
  const PARTNER_CREATE_FIELDS = { deals: ['client_name', 'client_phone', 'property_type', 'unit_ref', 'amount', 'notes'], leads: ['full_name', 'phone', 'interest', 'client_type', 'notes'], visits: ['client_name', 'visit_at', 'visit_type', 'notes'], documents: ['title', 'category', 'url', 'notes'] };

  async function handleScoped(req, res, workspace, user, affiliate, rest, { partnerView }) {
    const [kind, recordId, extra] = rest;
    if (extra !== undefined) return json(res, 404, { error: 'Not found' });
    const role = String(user.role).toLowerCase();
    if (!kind) {
      if (req.method === 'GET') return json(res, 200, { data: await detail(workspace, affiliate, { partnerView }) });
      if (req.method === 'PATCH' && !partnerView) {
        if (role !== 'super_admin') return forbid(res);
        const patch = clean('affiliates', await readBody(req), { partial: true });
        return json(res, 200, { data: affiliateView(await store.updateAffiliate(workspace, affiliate.id, patch)) });
      }
      if (req.method === 'PATCH' && partnerView) {
        if (role !== 'affiliate_manager') return forbid(res);
        const patch = clean('affiliates', await readBody(req), { partial: true, allowed: ['office_location', 'team_size', 'active_sellers', 'contact_name', 'contact_phone', 'contact_email'] });
        return json(res, 200, { data: affiliateView(await store.updateAffiliate(workspace, affiliate.id, patch)) });
      }
      return json(res, 405, { error: 'Method not allowed' });
    }
    if (kind === 'members') {
      if (recordId) return json(res, 404, { error: 'Not found' });
      if (req.method === 'GET') return json(res, 200, { data: await store.listMembers(workspace, affiliate.id) });
      if (req.method === 'POST') {
        if (partnerView ? role !== 'affiliate_manager' : role !== 'super_admin') return forbid(res);
        return createMember(req, res, workspace, user, affiliate, { partnerManager: partnerView });
      }
      return json(res, 405, { error: 'Method not allowed' });
    }
    if (!RECORD_KINDS.includes(kind)) return json(res, 404, { error: 'Not found' });
    if (req.method === 'GET' && !recordId) {
      const rows = await store.listRecords(workspace, kind, affiliate.id);
      return json(res, 200, { data: rows.map(row => recordView(kind, row, affiliate, { partnerView })) });
    }
    if (req.method === 'POST' && !recordId) {
      if (partnerView && !(PARTNER_CREATE[kind] || []).includes(role)) return forbid(res);
      const input = clean(kind, await readBody(req), partnerView ? { allowed: PARTNER_CREATE_FIELDS[kind] } : {});
      if (kind === 'deals' && input.stage === 'Won' && input.rebate_status === 'Cleared') input.rebate_cleared_at = new Date().toISOString();
      const created = await store.createRecord(workspace, kind, affiliate.id, input, userKey(user));
      return json(res, 201, { data: recordView(kind, created, affiliate, { partnerView }) });
    }
    if (req.method === 'PATCH' && recordId) {
      if (partnerView && !PARTNER_PATCH[kind]) return forbid(res);
      if (kind === 'documents') return json(res, 405, { error: 'Method not allowed' });
      const patch = clean(kind, await readBody(req), { partial: true, allowed: partnerView ? PARTNER_PATCH[kind] : undefined });
      if (kind === 'deals' && patch.rebate_status) patch.rebate_cleared_at = patch.rebate_status === 'Cleared' ? new Date().toISOString() : null;
      const updated = await store.updateRecord(workspace, kind, affiliate.id, recordId, patch);
      if (!updated) return json(res, 404, { error: 'Record not found' });
      return json(res, 200, { data: recordView(kind, updated, affiliate, { partnerView }) });
    }
    return json(res, 405, { error: 'Method not allowed' });
  }

  async function handle(req, res, url, user, workspace) {
    if (!isAffiliatePath(url.pathname)) return false;
    if (!user) { json(res, 401, { error: 'Authentication required' }); return true; }
    if (user.must_change_password) { json(res, 403, { error: 'Password change required before accessing the workspace.', code: 'PASSWORD_CHANGE_REQUIRED' }); return true; }
    const role = String(user.role || '').toLowerCase();
    const segments = url.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent); // drop "api"
    try {
      if (segments[0] === 'my-affiliate') {
        if (!isAffiliateRole(role)) { forbid(res); return true; }
        const membership = await store.membershipForUser(workspace, userKey(user));
        const affiliate = membership && await store.getAffiliate(workspace, membership.affiliate_id);
        if (!affiliate) { json(res, 404, { error: 'Your account is not linked to a partner company yet. Contact Aureum.' }); return true; }
        await handleScoped(req, res, workspace, user, affiliate, segments.slice(1), { partnerView: true });
        return true;
      }
      if (!ADMIN_ROLES.includes(role)) { forbid(res); return true; }
      const [, affiliateId, ...rest] = segments;
      if (!affiliateId) {
        if (req.method === 'GET') { json(res, 200, await listAll(workspace, url.searchParams)); return true; }
        if (req.method === 'POST') {
          if (role !== 'super_admin') { forbid(res); return true; }
          const input = clean('affiliates', await readBody(req));
          json(res, 201, { data: affiliateView(await store.createAffiliate(workspace, input, userKey(user))) });
          return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      const affiliate = await store.getAffiliate(workspace, affiliateId);
      if (!affiliate) { json(res, 404, { error: 'Partner not found' }); return true; }
      await handleScoped(req, res, workspace, user, affiliate, rest, { partnerView: false });
      return true;
    } catch (error) {
      if (error instanceof ValidationError) { json(res, 422, { error: error.message }); return true; }
      if (error.status === 409) { json(res, 409, { error: error.message }); return true; }
      throw error;
    }
  }

  return { handle };
}

module.exports = {
  AFFILIATE_ROLES, CATEGORIES, DEAL_STAGES, LEAD_STATUSES, VISIT_STATUSES, DOCUMENT_CATEGORIES,
  isAffiliateRole, isAffiliatePath, affiliateMayCall, maskPhone, kpisFor,
  createMemoryAffiliateStore, createSqlAffiliateStore, createAffiliateApi
};
