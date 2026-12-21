import assert from "node:assert/strict";

export const accessRoles = ["dokusho_import", "dokusho_web"];
export const loginRoles = accessRoles.map(role => role + "_issue51");

export async function createVerificationLogins(db) {
  const {rows:settings} = await db.query(`SELECT name, setting FROM pg_settings WHERE name IN
    ('log_statement','log_min_duration_statement','log_min_duration_sample','log_transaction_sample_rate','log_duration','log_parameter_max_length_on_error')`);
  const actual = Object.fromEntries(settings.map(row=>[row.name,row.setting]));
  assert.equal(actual.log_statement,"none");
  assert.equal(actual.log_min_duration_statement,"-1");
  assert.equal(actual.log_min_duration_sample,"-1");
  assert.equal(actual.log_transaction_sample_rate,"0");
  assert.equal(actual.log_duration,"off");
  assert.equal(actual.log_parameter_max_length_on_error,"0");
  const {rows:existing} = await db.query("SELECT rolname FROM pg_roles WHERE rolname=ANY($1)",[loginRoles]);
  assert.equal(existing.length,0);
  const secrets = [];
  await db.query("BEGIN");
  try {
    for (let i=0; i<loginRoles.length; i++) {
      // Neon requires a plaintext password for initial role creation. Generate it inside
      // PostgreSQL, so neither the SQL sent by the client nor its parameters contain it.
      // A failure rolls back both the role and its unusable password.
      await db.query(`DO $$
      DECLARE credential text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') || 'A!';
      BEGIN
        EXECUTE format('CREATE ROLE %I LOGIN INHERIT PASSWORD %L VALID UNTIL %L',
          '${loginRoles[i]}', credential, (clock_timestamp() + interval '1 hour')::text);
        EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET FALSE', '${accessRoles[i]}', '${loginRoles[i]}');
        PERFORM set_config('dokusho.verification_password', credential, true);
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION USING ERRCODE=SQLSTATE, MESSAGE='Temporary verification login creation failed';
      END $$;`);
      const {rows:[result]} = await db.query("SELECT current_setting('dokusho.verification_password') AS secret");
      assert.ok(result.secret.length >= 64);
      secrets.push(result.secret);
    }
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
