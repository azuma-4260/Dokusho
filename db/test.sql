BEGIN;
SET CONSTRAINTS books_current_edition DEFERRED;
INSERT INTO owners VALUES ('a','local','one'), ('b','local','two');
INSERT INTO books (book_id, owner_id, current_version) VALUES ('x','a',1), ('y','b',2);
INSERT INTO editions (book_id, version, format, digest, compressed_bytes, review_digest)
VALUES ('x',1,'1.0','first',100,'ok'), ('y',2,'1.0','other',100,'ok');
SET CONSTRAINTS ALL IMMEDIATE;

INSERT INTO notes (owner_id, note_id, book_id, version, target_kind, target_id)
VALUES ('a','n','x',1,'node','p');
INSERT INTO note_revisions (owner_id, note_id, revision, body_md) VALUES ('a','n',1,'draft');
INSERT INTO events (owner_id, event_id, device_id, book_id, version, entity_id, path)
VALUES ('a','e','phone','x',1,'p','["p"]');

DO $$
BEGIN
  BEGIN
    INSERT INTO editions SELECT * FROM editions WHERE book_id = 'x';
    RAISE EXCEPTION 'duplicate edition accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE books SET current_version = 2 WHERE book_id = 'x';
    RAISE EXCEPTION 'version from another book accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE notes SET version = 3;
    RAISE EXCEPTION 'missing note edition accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE events SET version = 3;
    RAISE EXCEPTION 'missing event edition accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE events SET owner_id = 'b';
    RAISE EXCEPTION 'foreign owner accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE notes SET book_id = 'y', version = 2;
    RAISE EXCEPTION 'note linked to another owner';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE books SET owner_id = 'a' WHERE book_id = 'y';
    RAISE EXCEPTION 'book transferred';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE editions SET digest = 'replacement';
    RAISE EXCEPTION 'edition overwritten';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

INSERT INTO editions (book_id, version, format, digest, compressed_bytes, review_digest)
VALUES ('x',2,'1.0','second',110,'ok');
UPDATE books SET current_version = 2 WHERE book_id = 'x';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM books b
    JOIN notes n USING (owner_id, book_id)
    JOIN note_revisions r USING (owner_id, note_id)
    JOIN events e USING (owner_id, book_id, version)
    WHERE b.book_id = 'x' AND b.current_version = 2
      AND n.version = 1 AND r.body_md = 'draft' AND e.entity_id = 'p'
  ) THEN
    RAISE EXCEPTION 'lost personal data after edition switch';
  END IF;
END $$;
UPDATE books SET current_version = 1 WHERE book_id = 'x';
DO $$
BEGIN
  BEGIN
    DELETE FROM editions WHERE book_id = 'x' AND version = 2;
    RAISE EXCEPTION 'inactive edition deleted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
ROLLBACK;
