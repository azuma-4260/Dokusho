BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dokusho_import') THEN
    CREATE ROLE dokusho_import NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dokusho_web') THEN
    CREATE ROLE dokusho_web NOLOGIN NOINHERIT;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname IN ('dokusho_import','dokusho_web')
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit))
    OR EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
      WHERE r.rolname IN ('dokusho_import','dokusho_web')) THEN
    RAISE EXCEPTION '既存の実行ロールに不要な属性またはロール所属があります。';
  END IF;
  EXECUTE format('REVOKE CONNECT, TEMPORARY, CREATE ON DATABASE %I FROM PUBLIC, dokusho_import, dokusho_web', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO dokusho_import, dokusho_web', current_database());
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC, dokusho_import, dokusho_web;
GRANT USAGE ON SCHEMA public TO dokusho_import, dokusho_web;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, dokusho_import, dokusho_web;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, dokusho_import, dokusho_web;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, dokusho_import, dokusho_web;

GRANT SELECT (owner_id) ON owners TO dokusho_import;
GRANT SELECT ON books TO dokusho_import;
GRANT INSERT (book_id, owner_id, current_version) ON books TO dokusho_import;
GRANT UPDATE (current_version, metadata, normalized_search, cover_key) ON books TO dokusho_import;
GRANT SELECT, INSERT ON editions, edition_chunks TO dokusho_import;
GRANT SELECT, INSERT ON note_migrations TO dokusho_import;
GRANT EXECUTE ON FUNCTION plan_import(text,text,integer,text) TO dokusho_import;

GRANT SELECT (owner_id, issuer, subject) ON owners TO dokusho_web;
GRANT SELECT, INSERT, DELETE ON login_attempts, sessions TO dokusho_web;
GRANT SELECT ON active_sessions TO dokusho_web;
GRANT UPDATE (last_used, token_hash, rotated_at) ON active_sessions TO dokusho_web;
GRANT SELECT ON books, editions, edition_chunks, note_migrations TO dokusho_web;
GRANT EXECUTE ON FUNCTION append_memo(text,text,text,integer,text,text,bigint,text,uuid) TO dokusho_web;

GRANT SELECT, INSERT ON notes, note_revisions, events, positions TO dokusho_import, dokusho_web;
GRANT UPDATE (revision, event_id, position) ON positions TO dokusho_import, dokusho_web;
GRANT EXECUTE ON FUNCTION save_position(text,text,integer,text,text,integer,jsonb) TO dokusho_import, dokusho_web;

-- PostgreSQL requires UPDATE on at least one column for SELECT FOR UPDATE/SHARE.
-- The immutable triggers reject writes to these lock-only columns.
GRANT UPDATE (version) ON editions TO dokusho_import, dokusho_web;
GRANT UPDATE (note_id) ON notes TO dokusho_import, dokusho_web;
GRANT UPDATE (owner_id) ON owners TO dokusho_web;

COMMIT;
