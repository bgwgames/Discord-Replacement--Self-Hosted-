import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const empty = () => ({ users: [], sessions: {}, junctions: [] });

export async function openStorage({ directory, databaseUrl, requireDatabase }) {
  if (!databaseUrl) {
    if (requireDatabase) throw new Error('DATABASE_URL is required on this host.');
    const path = join(directory, 'relay.json');
    mkdirSync(directory, { recursive: true });
    return {
      load: async () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : empty(),
      save: async state => {
        writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600 });
        renameSync(path + '.tmp', path);
      },
    };
  }

  const pool = new pg.Pool({
    connectionString: databaseUrl, enableChannelBinding: true, max: 2,
    connectionTimeoutMillis: 15_000, query_timeout: 15_000,
  });
  pool.on('error', () => console.error('An idle Postgres connection was lost.'));
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS relay_metadata (
      singleton boolean PRIMARY KEY CHECK (singleton),
      revision bigint NOT NULL DEFAULT 0,
      metadata jsonb NOT NULL
    )`);
    await pool.query('INSERT INTO relay_metadata (singleton, metadata) VALUES (true, $1) ON CONFLICT DO NOTHING',
      [JSON.stringify(empty())]);
  } catch (error) {
    await pool.end();
    throw error;
  }
  let revision;
  return {
    async load() {
      const { rows: [row] } = await pool.query('SELECT revision, metadata FROM relay_metadata WHERE singleton');
      if (!row) throw new Error('The Relay metadata row is missing.');
      revision = row.revision;
      return row.metadata;
    },
    async save(state) {
      const { rows: [row] } = await pool.query(`UPDATE relay_metadata
        SET metadata = $1, revision = revision + 1 WHERE singleton AND revision = $2 RETURNING revision`,
        [JSON.stringify(state), revision]);
      if (!row) throw Object.assign(new Error('Relay metadata changed in another server process.'), { code: 'STALE_METADATA' });
      revision = row.revision;
    },
  };
}
