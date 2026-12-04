import pg from 'pg';
import { type Db, SqlStore } from './sql-store';

const numbered = (sql: string) => {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
};

class PgDb implements Db {
  constructor(
    private readonly target: pg.Pool | pg.PoolClient,
    private readonly pool: pg.Pool,
    private readonly owner: boolean,
  ) {}

  async run(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.target.query(numbered(sql), params)).rowCount ?? 0;
  }

  async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.target.query(numbered(sql), params)).rows as T[];
  }

  async tx<T>(work: (db: Db) => Promise<T>): Promise<T> {
    if (!this.owner) return work(this);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(new PgDb(client, this.pool, false));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export class PostgresStore extends SqlStore {
  static async connect(url: string): Promise<PostgresStore> {
    const plain = /sslmode=disable/.test(url) || /@(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal)[:/]/.test(url);
    const pool = new pg.Pool({
      connectionString: url,
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ...(plain ? {} : { ssl: { rejectUnauthorized: false } }),
    });
    const store = new PostgresStore(new PgDb(pool, pool, true));
    await store.init();
    return store;
  }
}
