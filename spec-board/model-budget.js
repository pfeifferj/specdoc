const { numberConfig } = require('./config')

async function migrateModelBudget (db) {
  await db.query(`CREATE TABLE IF NOT EXISTS spec_board_model_budget (
    scope text NOT NULL, day date NOT NULL DEFAULT CURRENT_DATE,
    calls integer NOT NULL DEFAULT 0, tokens bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (scope, day))`)
  await db.query(`CREATE TABLE IF NOT EXISTS spec_board_model_cooldown (
    scope text PRIMARY KEY, reserved_at timestamptz NOT NULL DEFAULT now())`)
}

function budgetConfig (env = process.env) {
  const read = (name, fallback) => numberConfig(name, fallback, { min: 1, max: 1000000000 }, env)
  return { globalCalls: read('MODEL_DAILY_CALLS', 100), projectCalls: read('MODEL_PROJECT_DAILY_CALLS', 25),
    globalTokens: read('MODEL_DAILY_TOKENS', 2000000), projectTokens: read('MODEL_PROJECT_DAILY_TOKENS', 500000),
    cooldownSeconds: read('MODEL_COOLDOWN_SECONDS', 60), disabled: env.MODEL_AUTOMATION_DISABLED === 'true' }
}

async function releaseReservedTokens (db, scopes, day, tokens) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('specdoc-model-budget'))")
    const { rowCount } = await client.query(`UPDATE spec_board_model_budget SET tokens=tokens-$2
      WHERE scope=ANY($1::text[]) AND day=$3::date AND tokens >= $2 RETURNING scope`, [scopes, tokens, day])
    if (rowCount !== scopes.length) throw new Error('Model token reservation cannot be released')
    await client.query('COMMIT')
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error } finally { client.release() }
}

const modelReservationTokens = (payload, maxTokens) => Buffer.byteLength(JSON.stringify(payload)) + maxTokens + 1024
const budgetError = (message, retryAt) => Object.assign(new Error(message), {
  code: 'budget', ...(retryAt ? { retryAt: retryAt.getTime() } : {})
})

function budgetScopes (scopes, tokens, config) {
  if (config.disabled) throw Object.assign(new Error('Model automation is disabled'), { code: 'budget' })
  if (!Number.isSafeInteger(tokens) || tokens < 1) throw new Error('Invalid model token reservation')
  const projects = [...new Set(scopes)].filter(scope => /^[\w.-]+\/[\w.-]+$/.test(scope)).sort()
  if (!projects.length) throw Object.assign(new Error('Model calls require an admitted project scope'), { code: 'budget' })
  return ['*', ...projects]
}

async function checkModelBudget (db, scopes, tokens, { key, config = budgetConfig() } = {}) {
  const reservedScopes = budgetScopes(scopes, tokens, config)
  const { rows: [row] } = await db.query(`SELECT (CURRENT_DATE+1)::timestamptz AS reset_at,
    EXISTS (SELECT 1 FROM unnest($1::text[]) s(scope) LEFT JOIN spec_board_model_budget b
      ON b.scope=s.scope AND b.day=CURRENT_DATE WHERE
      COALESCE(b.calls,0) >= CASE WHEN s.scope='*' THEN $3::int ELSE $4::int END OR
      COALESCE(b.tokens,0)+$2::bigint > CASE WHEN s.scope='*' THEN $5::bigint ELSE $6::bigint END) AS exhausted,
    (SELECT reserved_at + $8 * interval '1 second' FROM spec_board_model_cooldown
      WHERE scope=$7 AND reserved_at > now()-$8 * interval '1 second') AS cooldown_until`,
  [reservedScopes, tokens, config.globalCalls, config.projectCalls, config.globalTokens, config.projectTokens, key || null, config.cooldownSeconds])
  if (row.exhausted) throw budgetError('Daily model budget exhausted', row.reset_at)
  if (row.cooldown_until) throw budgetError('Model trigger is cooling down', row.cooldown_until)
}

async function reserveModelBudget (db, scopes, tokens, { key, config = budgetConfig() } = {}) {
  const reservedScopes = budgetScopes(scopes, tokens, config)
  let day
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('specdoc-model-budget'))")
    await client.query("DELETE FROM spec_board_model_budget WHERE day < CURRENT_DATE - 7")
    await client.query("DELETE FROM spec_board_model_cooldown WHERE reserved_at < now() - interval '1 day'")
    if (key) {
      const { rows } = await client.query(`INSERT INTO spec_board_model_cooldown (scope) VALUES ($1)
        ON CONFLICT (scope) DO UPDATE SET reserved_at=now()
        WHERE spec_board_model_cooldown.reserved_at <= now() - ($2 * interval '1 second') RETURNING scope`, [key, config.cooldownSeconds])
      if (!rows.length) {
        const { rows: [row] } = await client.query("SELECT reserved_at + $2 * interval '1 second' AS retry_at FROM spec_board_model_cooldown WHERE scope=$1", [key, config.cooldownSeconds])
        throw budgetError('Model trigger is cooling down', row.retry_at)
      }
    }
    for (const scope of reservedScopes) {
      const global = scope === '*'
      await client.query('INSERT INTO spec_board_model_budget (scope) VALUES ($1) ON CONFLICT DO NOTHING', [scope])
      const { rows } = await client.query(`UPDATE spec_board_model_budget SET calls=calls+1, tokens=tokens+$2
        WHERE scope=$1 AND day=CURRENT_DATE AND calls < $3 AND tokens+$2 <= $4 RETURNING day::text AS day`,
      [scope, tokens, global ? config.globalCalls : config.projectCalls, global ? config.globalTokens : config.projectTokens])
      if (!rows.length) {
        const { rows: [row] } = await client.query('SELECT (CURRENT_DATE+1)::timestamptz AS retry_at')
        throw budgetError('Daily model budget exhausted', row.retry_at)
      }
      day = rows[0].day
    }
    await client.query('COMMIT')
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
  let release
  return { releaseTokens () {
    release ||= Promise.resolve().then(() => releaseReservedTokens(db, reservedScopes, day, tokens))
    return release
  } }
}

module.exports = { migrateModelBudget, budgetConfig, modelReservationTokens, checkModelBudget, reserveModelBudget }
