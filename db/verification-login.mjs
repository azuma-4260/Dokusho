import assert from "node:assert/strict";

export const accessRoles = ["dokusho_import", "dokusho_web"];
export const loginRoles = accessRoles.map(role => role + "_issue51");

const roleName = /^[a-z_][a-z0-9_]{0,62}$/;

export async function assertQuietLogs(db) {
  const {rows:settings} = await db.query(`SELECT name, setting FROM pg_settings WHERE name IN
    ('log_statement','log_min_duration_statement','log_min_duration_sample','log_transaction_sample_rate','log_duration','log_parameter_max_length_on_error')`);
  const actual = Object.fromEntries(settings.map(row=>[row.name,row.setting]));
  assert.equal(actual.log_statement,"none");
  assert.equal(actual.log_min_duration_statement,"-1");
  assert.equal(actual.log_min_duration_sample,"-1");
  assert.equal(actual.log_transaction_sample_rate,"0");
  assert.equal(actual.log_duration,"off");
  assert.equal(actual.log_parameter_max_length_on_error,"0");
}

// Creates a login that inherits exactly one restricted role and returns its password.
// Call inside a transaction: a failure must roll back both the role and its password.
export async function createLogin(db, accessRole, loginRole, lifetime) {
  assert.ok(accessRoles.includes(accessRole));
  assert.match(loginRole, roleName);
  assert.match(lifetime, /^\d+ (hour|hours|day|days)$/);
  // Neon requires a plaintext password for initial role creation. Generate it inside
  // PostgreSQL, so neither the SQL sent by the client nor its parameters contain it.
  await db.query(`DO $$
  DECLARE credential text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') || 'A!';
  BEGIN
    EXECUTE format('CREATE ROLE %I LOGIN INHERIT PASSWORD %L VALID UNTIL %L',
      '${loginRole}', credential, (clock_timestamp() + interval '${lifetime}')::text);
    EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET FALSE', '${accessRole}', '${loginRole}');
    PERFORM set_config('dokusho.verification_password', credential, true);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION USING ERRCODE=SQLSTATE, MESSAGE='Login creation failed';
  END $$;`);
  const {rows:[result]} = await db.query("SELECT current_setting('dokusho.verification_password') AS secret");
  assert.ok(result.secret.length >= 64);
  return result.secret;
}

export async function createVerificationLogins(db) {
  await assertQuietLogs(db);
  const {rows:existing} = await db.query("SELECT rolname FROM pg_roles WHERE rolname=ANY($1)",[loginRoles]);
  assert.equal(existing.length,0);
  const secrets = [];
  await db.query("BEGIN");
  try {
    for (let i=0; i<loginRoles.length; i++) secrets.push(await createLogin(db, accessRoles[i], loginRoles[i], "1 hour"));
    await db.query("COMMIT");
    return secrets;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function dropVerificationLogins(db) {
  await db.query(`DROP ROLE IF EXISTS ${loginRoles.join(", ")}`);
}
