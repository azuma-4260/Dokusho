BEGIN;

CREATE TABLE owners (
  owner_id text PRIMARY KEY,
  issuer text NOT NULL,
  subject text NOT NULL,
  UNIQUE (issuer, subject)
);

CREATE TABLE login_attempts (
  token_hash text PRIMARY KEY,
  state text NOT NULL,
  nonce text NOT NULL,
  verifier text NOT NULL,
  remember boolean NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES owners ON DELETE CASCADE,
  token_hash text UNIQUE NOT NULL,
  remember boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  rotated_at timestamptz NOT NULL DEFAULT now(),
  last_used timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION revoke_owner_sessions() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM sessions WHERE owner_id = OLD.owner_id;
  RETURN NEW;
END $$;

CREATE TRIGGER revoke_on_identity_change
  AFTER UPDATE OF issuer, subject ON owners
  FOR EACH ROW WHEN (OLD.issuer <> NEW.issuer OR OLD.subject <> NEW.subject)
  EXECUTE FUNCTION revoke_owner_sessions();

CREATE VIEW active_sessions AS
  SELECT * FROM sessions
  WHERE last_used > now() - CASE WHEN remember THEN interval '720 hours' ELSE interval '30 minutes' END
    AND created_at > now() - CASE WHEN remember THEN interval '4320 hours' ELSE interval '8 hours' END;

CREATE TABLE books (
  book_id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES owners,
  current_version integer NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}',
  normalized_search text NOT NULL DEFAULT '',
  cover_key text,
  UNIQUE (owner_id, book_id)
);

CREATE TABLE editions (
  book_id text REFERENCES books,
  version integer CHECK (version > 0),
  format text NOT NULL,
  digest text NOT NULL,
  compressed_bytes bigint NOT NULL CHECK (compressed_bytes >= 0),
  review_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (book_id, version)
);

ALTER TABLE books ADD CONSTRAINT books_current_edition
  FOREIGN KEY (book_id, current_version) REFERENCES editions (book_id, version)
  DEFERRABLE INITIALLY IMMEDIATE;

CREATE FUNCTION reject_immutable_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%', TG_ARGV[0] USING ERRCODE = '23514';
END $$;

CREATE TRIGGER immutable_edition
  BEFORE UPDATE OR DELETE ON editions
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_change('editions are immutable');

CREATE TRIGGER immutable_owner_id
  BEFORE UPDATE OF owner_id ON owners
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_change('owner id is immutable');

CREATE TRIGGER immutable_book_owner
  BEFORE UPDATE OF owner_id ON books
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id)
  EXECUTE FUNCTION reject_immutable_change('book owner is immutable');

CREATE TABLE notes (
  owner_id text,
  note_id text,
  book_id text NOT NULL,
  version integer NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('book', 'node', 'edge', 'term')),
  target_id text,
  CHECK (target_kind = 'book' OR target_id IS NOT NULL),
  PRIMARY KEY (owner_id, note_id),
  UNIQUE (owner_id, book_id, note_id),
  FOREIGN KEY (owner_id, book_id) REFERENCES books (owner_id, book_id),
  FOREIGN KEY (book_id, version) REFERENCES editions (book_id, version)
);

CREATE TRIGGER immutable_note_id
  BEFORE UPDATE OF note_id ON notes
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_change('note id is immutable');

CREATE TABLE note_migrations (
  owner_id text,
  book_id text,
  to_version integer,
  note_id text,
  status text NOT NULL CHECK (status IN ('inherited', 'oldOnly', 'pending')),
  PRIMARY KEY (owner_id, book_id, to_version, note_id),
  FOREIGN KEY (owner_id, book_id, note_id) REFERENCES notes (owner_id, book_id, note_id),
  FOREIGN KEY (book_id, to_version) REFERENCES editions (book_id, version)
);

CREATE TABLE note_revisions (
  owner_id text,
  note_id text,
  revision bigint CHECK (revision > 0),
  body_md text NOT NULL,
  base_revision bigint CHECK (base_revision < revision),
  deleted_at timestamptz,
  update_id uuid,
  UNIQUE (owner_id, note_id, update_id),
  PRIMARY KEY (owner_id, note_id, revision),
  FOREIGN KEY (owner_id, note_id) REFERENCES notes (owner_id, note_id),
  FOREIGN KEY (owner_id, note_id, base_revision)
    REFERENCES note_revisions (owner_id, note_id, revision)
);

CREATE INDEX revision_children ON note_revisions (owner_id, note_id, base_revision);

CREATE FUNCTION append_memo(p_owner text, p_note text, p_book text, p_version integer,
  p_kind text, p_target text, p_base bigint, p_body text, p_update uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  previous note_revisions%ROWTYPE;
BEGIN
  INSERT INTO notes VALUES (p_owner, p_note, p_book, p_version, p_kind, p_target)
    ON CONFLICT DO NOTHING;
  PERFORM FROM notes WHERE owner_id=p_owner AND note_id=p_note FOR UPDATE;

  SELECT * INTO previous FROM note_revisions
    WHERE owner_id=p_owner AND note_id=p_note AND update_id=p_update;
  IF FOUND THEN
    RETURN previous.body_md=p_body AND previous.base_revision IS NOT DISTINCT FROM p_base;
  END IF;

  INSERT INTO note_revisions (owner_id, note_id, revision, base_revision, body_md, update_id)
    SELECT p_owner, p_note, coalesce(max(revision),0)+1, p_base, p_body, p_update
    FROM note_revisions WHERE owner_id=p_owner AND note_id=p_note;
  RETURN true;
END $$;

CREATE TABLE events (
  owner_id text,
  event_id text,
  device_id text NOT NULL,
  book_id text NOT NULL,
  version integer NOT NULL,
  entity_id text NOT NULL,
  path jsonb NOT NULL,
  visited_at timestamptz NOT NULL DEFAULT now(),
  received_order bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (owner_id, event_id),
  FOREIGN KEY (owner_id, book_id) REFERENCES books (owner_id, book_id),
  FOREIGN KEY (book_id, version) REFERENCES editions (book_id, version)
);

CREATE INDEX visit_history ON events (owner_id, book_id, version, received_order DESC);

CREATE TABLE positions (
  owner_id text,
  book_id text,
  version integer,
  device_id text,
  revision integer NOT NULL CHECK (revision > 0),
  event_id text NOT NULL,
  position jsonb NOT NULL,
  PRIMARY KEY (owner_id, book_id, version, device_id),
  UNIQUE (owner_id, book_id, version, revision),
  FOREIGN KEY (owner_id, event_id) REFERENCES events (owner_id, event_id),
  FOREIGN KEY (owner_id, book_id) REFERENCES books (owner_id, book_id),
  FOREIGN KEY (book_id, version) REFERENCES editions (book_id, version)
);

CREATE FUNCTION save_position(p_owner text, p_book text, p_version integer, p_device text,
  p_event text, p_base integer, p_position jsonb)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  latest positions%ROWTYPE;
BEGIN
  PERFORM FROM editions WHERE book_id=p_book AND version=p_version FOR UPDATE;
  SELECT * INTO latest FROM positions
    WHERE owner_id=p_owner AND book_id=p_book AND version=p_version
    ORDER BY revision DESC LIMIT 1;
  IF latest.event_id=p_event AND latest.device_id=p_device AND latest.position=p_position THEN
    RETURN latest.revision;
  END IF;

  INSERT INTO events (owner_id, event_id, device_id, book_id, version, entity_id, path)
    VALUES (p_owner,p_event,p_device,p_book,p_version,p_position->'path'->>-1,p_position->'path')
    ON CONFLICT DO NOTHING;
  IF NOT FOUND OR p_base <> coalesce(latest.revision,0) THEN
    RETURN NULL;
  END IF;

  INSERT INTO positions VALUES (p_owner,p_book,p_version,p_device,p_base+1,p_event,p_position)
    ON CONFLICT (owner_id,book_id,version,device_id) DO UPDATE
      SET revision=excluded.revision, event_id=excluded.event_id, position=excluded.position;
  RETURN p_base+1;
END $$;

CREATE TABLE edition_chunks (
  book_id text,
  version integer,
  part integer CHECK (part >= 0),
  payload bytea NOT NULL,
  PRIMARY KEY (book_id, version, part),
  FOREIGN KEY (book_id, version) REFERENCES editions (book_id, version)
);

CREATE TRIGGER immutable_chunk
  BEFORE UPDATE OR DELETE ON edition_chunks
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_change('edition chunks are immutable');

CREATE FUNCTION plan_import(p_owner text, p_book text, p_version integer, p_digest text)
RETURNS TABLE(previous_version integer, already_registered boolean, note_count integer)
LANGUAGE plpgsql AS $$
DECLARE
  existing_owner text;
  existing_digest text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_book, 0));
  IF NOT EXISTS (SELECT FROM owners WHERE owner_id = p_owner) THEN
    RAISE EXCEPTION '所有者が登録されていません。';
  END IF;

  SELECT owner_id, current_version INTO existing_owner, previous_version
    FROM books WHERE book_id = p_book FOR UPDATE;
  IF FOUND AND existing_owner <> p_owner THEN
    RAISE EXCEPTION '書籍の所有者が異なります。';
  END IF;

  SELECT digest INTO existing_digest FROM editions
    WHERE book_id = p_book AND version = p_version;
  already_registered := FOUND;
  note_count := 0;
  IF already_registered THEN
    IF existing_digest IS DISTINCT FROM p_digest THEN
      RAISE EXCEPTION '同じ版番号で内容が異なります。';
    END IF;
  ELSIF p_version < previous_version THEN
    RAISE EXCEPTION '現行版より古い版番号です。';
  ELSIF previous_version IS NOT NULL THEN
    SELECT count(*) INTO note_count FROM notes WHERE book_id = p_book;
  END IF;

  RETURN NEXT;
END $$;

COMMIT;
