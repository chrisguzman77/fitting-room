import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

// A stand-in for Cloudflare D1 in Node tests, built on Node's own SQLite. It runs the real
// migration files and covers the parts of D1 the Worker uses: prepare().bind() with first(),
// all() and run(), and batch().

const MIGRATIONS = new URL('../migrations/', import.meta.url);

// D1 hands back BLOB columns as plain arrays of numbers, so the stand-in does the same.
function asD1Row(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([column, value]) => [column, value instanceof Uint8Array ? [...value] : value]),
  );
}

class TestStatement {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...params: unknown[]): TestStatement {
    return new TestStatement(this.sqlite, this.sql, params as SQLInputValue[]);
  }

  // Run the statement and return every row it gives back, RETURNING rows included.
  rows(): Record<string, unknown>[] {
    return this.sqlite
      .prepare(this.sql)
      .all(...this.params)
      .map((row) => asD1Row(row as Record<string, unknown>));
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.rows()[0];
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }

  async all<T = Record<string, unknown>>() {
    return { results: this.rows() as T[], success: true, meta: {} };
  }

  async run() {
    const { changes } = this.sqlite.prepare(this.sql).run(...this.params);
    return { results: [], success: true, meta: { changes: Number(changes) } };
  }
}

export type TestDb = D1Database & { sqlite: DatabaseSync };

export function createTestDb(): TestDb {
  const sqlite = new DatabaseSync(':memory:');
  // D1 always enforces foreign keys.
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }

  const db = {
    sqlite,
    prepare: (sql: string) => new TestStatement(sqlite, sql),
    // Like D1, a batch is one transaction: if any statement fails, none of them count.
    async batch(statements: TestStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((statement) => ({ results: statement.rows(), success: true, meta: {} }));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return db as unknown as TestDb;
}
