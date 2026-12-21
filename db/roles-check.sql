BEGIN;

INSERT INTO owners VALUES ('roles-check-owner','https://example.invalid','roles-check');
SET CONSTRAINTS books_current_edition DEFERRED;
SET LOCAL ROLE dokusho_import;
DO $$
DECLARE
  statement text;
BEGIN
  IF current_user <> 'dokusho_import' THEN RAISE EXCEPTION 'CLI role not selected'; END IF;
  IF (SELECT already_registered FROM plan_import('roles-check-owner','roles-check',1,'digest')) THEN
    RAISE EXCEPTION 'unexpected registered edition';
  END IF;
  INSERT INTO books(book_id,owner_id,current_version) VALUES ('roles-check','roles-check-owner',1);
  INSERT INTO editions(book_id,version,format,digest,compressed_bytes,review_digest)
    VALUES ('roles-check',1,'test','digest',1,'review');
  INSERT INTO edition_chunks VALUES ('roles-check',1,0,decode('00','hex'));
  IF NOT (SELECT already_registered FROM plan_import('roles-check-owner','roles-check',1,'digest')) THEN
    RAISE EXCEPTION 'registered edition not found';
  END IF;
  IF pg_database_size(current_database()) <= 0 THEN RAISE EXCEPTION 'database size unavailable'; END IF;
  FOREACH statement IN ARRAY ARRAY[
    'CREATE TABLE unauthorized(id int)', 'CREATE TEMP TABLE unauthorized(id int)',
    'ALTER TABLE books ADD COLUMN unauthorized int', 'CREATE ROLE unauthorized',
    'SELECT * FROM sessions', 'UPDATE editions SET version=2 WHERE book_id=''roles-check''',
    'DELETE FROM edition_chunks WHERE book_id=''roles-check'''
  ] LOOP
    BEGIN
      EXECUTE statement;
      RAISE EXCEPTION 'CLI unexpectedly allowed: %', statement;
    EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
    END;
  END LOOP;
  GRANT UPDATE ON books TO dokusho_web;
  IF has_column_privilege('dokusho_web','books','current_version','UPDATE') THEN
    RAISE EXCEPTION 'CLI granted an unauthorized privilege';
  END IF;
END $$;

RESET ROLE;
SET LOCAL ROLE dokusho_web;
DO $$
DECLARE
  statement text;
BEGIN
  IF current_user <> 'dokusho_web' THEN RAISE EXCEPTION 'Web role not selected'; END IF;
  IF (SELECT digest FROM editions WHERE book_id='roles-check') IS DISTINCT FROM 'digest' THEN
    RAISE EXCEPTION 'edition not readable';
  END IF;
  INSERT INTO sessions(owner_id,token_hash,remember)
    SELECT owner_id,'roles-check-token',false FROM owners WHERE issuer='https://example.invalid' AND subject='roles-check' FOR SHARE;
  UPDATE active_sessions SET last_used=now() WHERE token_hash='roles-check-token';
  IF NOT append_memo('roles-check-owner','roles-check-note','roles-check',1,'book',NULL,NULL,'架空のメモ',gen_random_uuid()) THEN
    RAISE EXCEPTION 'memo not saved';
  END IF;
  IF save_position('roles-check-owner','roles-check',1,'device','roles-check-event',0,'{"path":["a"]}'::jsonb) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'position not saved';
  END IF;
  IF NOT EXISTS (SELECT FROM note_revisions WHERE note_id='roles-check-note' AND body_md='架空のメモ') THEN
    RAISE EXCEPTION 'saved memo not found';
  END IF;
  FOREACH statement IN ARRAY ARRAY[
    'INSERT INTO owners VALUES (''intruder'',''x'',''x'')',
    'UPDATE owners SET owner_id=''intruder'' WHERE owner_id=''roles-check-owner''',
    'UPDATE owners SET subject=''intruder'' WHERE owner_id=''roles-check-owner''',
    'UPDATE notes SET note_id=''intruder'' WHERE note_id=''roles-check-note''',
    'UPDATE books SET current_version=2 WHERE book_id=''roles-check''',
    'INSERT INTO editions(book_id,version,format,digest,compressed_bytes,review_digest) VALUES (''roles-check'',2,''test'',''d'',1,''r'')',
    'SELECT * FROM plan_import(''roles-check-owner'',''roles-check'',2,''digest'')',
    'CREATE TABLE unauthorized(id int)', 'CREATE TEMP TABLE unauthorized(id int)',
    'ALTER TABLE books ADD COLUMN unauthorized int', 'CREATE ROLE unauthorized'
  ] LOOP
    BEGIN
      EXECUTE statement;
      RAISE EXCEPTION 'Web unexpectedly allowed: %', statement;
    EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
    END;
  END LOOP;
  GRANT SELECT ON sessions TO dokusho_import;
  IF has_table_privilege('dokusho_import','sessions','SELECT') THEN
    RAISE EXCEPTION 'Web granted an unauthorized privilege';
  END IF;
END $$;

RESET ROLE;
DO $$
BEGIN
  IF pg_has_role('dokusho_import','dokusho_web','SET') OR pg_has_role('dokusho_web','dokusho_import','SET')
      OR pg_has_role('dokusho_import',current_user,'SET') OR pg_has_role('dokusho_web',current_user,'SET') THEN
    RAISE EXCEPTION 'runtime role can switch to a privileged role';
  END IF;
END $$;
ROLLBACK;
