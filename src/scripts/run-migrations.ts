import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pool } from '../config/db';

// Lock arbitrario pero estable: evita que dos replicas migren a la vez al desplegar.
const ADVISORY_LOCK_KEY = 4_812_557;

const TRACKING_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename    TEXT PRIMARY KEY,
    checksum    TEXT NOT NULL,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`;

function checksumOf(sql: string): string {
  return crypto.createHash('sha256').update(sql).digest('hex');
}

async function runMigrations(): Promise<void> {
  const migrationsDir = path.join(__dirname, '../../migrations');

  if (!fs.existsSync(migrationsDir)) {
    console.log('No migrations directory found.');
    return;
  }

  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

  if (files.length === 0) {
    console.log('No migration files found.');
    return;
  }

  const client = await pool.connect();

  try {
    await client.query(TRACKING_TABLE_SQL);
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);

    const applied = await client.query<{ filename: string; checksum: string }>(
      'SELECT filename, checksum FROM schema_migrations'
    );
    const appliedByName = new Map(applied.rows.map((row) => [row.filename, row.checksum]));

    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
      const checksum = checksumOf(sql);
      const previousChecksum = appliedByName.get(file);

      if (previousChecksum !== undefined) {
        if (previousChecksum !== checksum) {
          // Editar una migracion ya aplicada deja la BD y el repo desincronizados
          // en silencio; es mejor fallar el arranque que arrastrar la divergencia.
          throw new Error(
            `Migration ${file} was already applied with a different checksum. ` +
              'Create a new migration instead of editing an applied one.'
          );
        }
        continue;
      }

      console.log(`Applying ${file}...`);

      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [
          file,
          checksum,
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }

      console.log(`Applied ${file}`);
    }

    console.log('All migrations completed successfully.');
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

runMigrations()
  .then(() => pool.end())
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error('Migration failed:', error);
    await pool.end().catch(() => undefined);
    process.exit(1);
  });
