import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('版の参照を検査し、現行版を切り替えてもメモと履歴を残す', async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('./test.sql', import.meta.url), 'utf8'));
  } finally {
    await db.close();
  }
});
