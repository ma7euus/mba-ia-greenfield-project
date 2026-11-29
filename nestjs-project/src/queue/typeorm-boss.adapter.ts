import type { QueryRunner } from 'typeorm';

/** The `Db` contract pg-boss accepts in the `db` option of send()/insert()/... */
export interface PgBossDb {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

interface PgResultLike {
  rows: unknown[];
}

const isPgResultArray = (raw: unknown): raw is PgResultLike[] =>
  Array.isArray(raw) &&
  raw.length > 0 &&
  raw.every(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      Array.isArray((item as PgResultLike).rows),
  );

/**
 * Wraps the QueryRunner of an open TypeORM transaction as a pg-boss `Db`, so a
 * job insert joins the caller's transaction (phase-03-videos/TD-13). pg-boss
 * has no built-in TypeORM adapter. Multi-statement texts must yield every
 * statement's result as an array, the way `pg` does (library-refs → pg-boss).
 */
export const fromTypeOrm = (queryRunner: QueryRunner): PgBossDb => ({
  async executeSql(text: string, values: unknown[] = []) {
    const result = (await queryRunner.query(text, values, true)) as {
      records: unknown[];
      raw: unknown;
    };
    if (isPgResultArray(result.raw)) {
      return result.raw as unknown as { rows: unknown[] };
    }
    return { rows: result.records };
  },
});
