const { Pool } = require('pg');

function resolveDatabaseDriver(value = process.env.AUREUM_DATABASE_DRIVER) {
  const fallback = process.env.NODE_ENV === 'production' ? 'postgres' : 'neon';
  const driver = String(value || fallback).trim().toLowerCase();
  const isVercelPreview = String(process.env.VERCEL_ENV || '').trim().toLowerCase() === 'preview';
  const isProductionRuntime = process.env.NODE_ENV === 'production' && !isVercelPreview;
  if (!['postgres', 'neon'].includes(driver)) {
    throw new Error(`Unsupported AUREUM_DATABASE_DRIVER: ${driver || '(empty)'}. Use postgres or neon.`);
  }
  if (isProductionRuntime && driver !== 'postgres') {
    throw new Error('Production requires AUREUM_DATABASE_DRIVER=postgres. Neon is development-only.');
  }
  return driver;
}

function taggedQuery(pool, strings, values) {
  let text = '';
  for (let index = 0; index < strings.length; index += 1) {
    text += strings[index];
    if (index < values.length) text += `$${index + 1}`;
  }
  return pool.query(text, values).then(result => result.rows);
}

// Restrict the interactive API's JIT policy to its own PostgreSQL sessions.
// LLVM compilation can dwarf CRM OLTP query execution and compete with
// concurrent requests. Migrations and offline clients keep server defaults.
function postgresConnectionOptions(connectionString, workload) {
  if (workload !== 'crm-oltp') return { connectionString };
  const jit = String(process.env.AUREUM_DATABASE_JIT || 'off').trim().toLowerCase();
  if (!['on','off'].includes(jit)) throw new Error('AUREUM_DATABASE_JIT must be on or off.');
  const jitOption = '-c jit=' + jit;
  // node-postgres merges URI options over the Pool config. Preserve any
  // existing startup options and append the explicit application policy.
  let url;
  try { url = new URL(connectionString); } catch { /* driver validates the connection string */ }
  if (url?.searchParams.has('options')) {
    const existing = url.searchParams.getAll('options').at(-1) || '';
    url.searchParams.set('options', [existing.trim(),jitOption].filter(Boolean).join(' '));
    return { connectionString: url.toString() };
  }
  const inherited = String(process.env.PGOPTIONS || '').trim();
  return { connectionString, options: [inherited,jitOption].filter(Boolean).join(' ') };
}

function createPostgresSql(connectionString, { workload, isolatedWorker = false } = {}) {
  if (!connectionString) throw new Error('A PostgreSQL connection string is required.');
  const pool = new Pool({
    ...postgresConnectionOptions(connectionString, workload),
    // Background reminders must not use interactive API connection slots.
    max: isolatedWorker ? 1 : Number(process.env.AUREUM_DATABASE_POOL_SIZE || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: isolatedWorker ? 2_000 : 10_000,
    ...(isolatedWorker ? {application_name:'crm-lead-reminder-worker'} : {})
  });
  const sql = (strings, ...values) => taggedQuery(pool, strings, values);
  sql.query = (text, values = []) => pool.query(text, values).then(result => result.rows);
  sql.pool = pool;
  sql.end = () => pool.end();
  return sql;
}

function createNeonSql(connectionString) {
  if (!connectionString) throw new Error('A database connection string is required.');
  const { neon } = require('@neondatabase/serverless');
  return neon(connectionString);
}

function createDatabaseSql(connectionString, { driver = resolveDatabaseDriver() } = {}) {
  const isVercelPreview = String(process.env.VERCEL_ENV || '').trim().toLowerCase() === 'preview';
  const isProductionRuntime = process.env.NODE_ENV === 'production' && !isVercelPreview;
  if (isProductionRuntime && connectionString) {
    try {
      const databaseHost = new URL(connectionString).hostname.toLowerCase();
      if (databaseHost === 'neon.tech' || databaseHost.endsWith('.neon.tech')) throw new Error('Production DATABASE_URL must point to the VPS PostgreSQL service, not Neon.');
    } catch (error) {
      if (error.message.includes('not Neon')) throw error;
    }
  }
  return driver === 'postgres' ? createPostgresSql(connectionString) : createNeonSql(connectionString);
}

module.exports = { createPostgresSql, createNeonSql, createDatabaseSql, resolveDatabaseDriver };
