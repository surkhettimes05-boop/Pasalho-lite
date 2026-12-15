import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';

const connectionString = process.env.FISCAL_TEST_DATABASE_URL;
if (process.env.APP_ENV !== 'test' || !connectionString) {
  throw new Error('Set APP_ENV=test and FISCAL_TEST_DATABASE_URL for a disposable PostgreSQL test database.');
}
const target = new URL(connectionString);
if (!['127.0.0.1', 'localhost', '::1'].includes(target.hostname)) {
  throw new Error('The fiscal concurrency proof may connect only to loopback PostgreSQL.');
}

const schema = `fiscal_review_${randomBytes(6).toString('hex')}`;
const clients = Array.from({ length: 4 }, () => new pg.Client({ connectionString }));
const [setup, first, second, other] = clients;
const sql = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const issue = (client, series, sale) => client.query(
  `SELECT ${schema}.lite_review_allocate_bill($1, $2) AS number`, [series, sale],
).then(({ rows }) => rows[0].number);

async function waitUntilBlocked(blockedClient) {
  const { rows: [{ pid }] } = await blockedClient.query('SELECT pg_backend_pid() AS pid');
  return pid;
}

async function assertBlocked(pid) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { rows: [{ blocked }] } = await setup.query(
      'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid],
    );
    if (blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`PostgreSQL backend ${pid} did not wait on the series row lock`);
}

test('shared PostgreSQL series serializes cashiers, replay, and rollback', async () => {
  try {
    await Promise.all(clients.map((client) => client.connect()));
    await Promise.all(clients.map((client) => client.query('SET statement_timeout = 10000')));
    await setup.query(`CREATE SCHEMA ${schema}`);
    await setup.query(`SET search_path TO ${schema}, public`);
    const source = (await sql('bill-series.sql'))
      .replaceAll('CREATE TEMP TABLE', 'CREATE TABLE')
      .replaceAll('pg_temp.', `${schema}.`);
    await setup.query(source);
    await setup.query(`INSERT INTO ${schema}.lite_review_bill_series(series_key) VALUES ('store'), ('other')`);

    // Two independent cashier connections race for the same configured series.
    await first.query('BEGIN');
    assert.equal(await issue(first, 'store', 'sale-one'), 1);
    await second.query('BEGIN');
    const secondPid = await waitUntilBlocked(second);
    const next = issue(second, 'store', 'sale-two');
    await assertBlocked(secondPid);
    await other.query('BEGIN');
    assert.equal(await issue(other, 'other', 'sale-other'), 1);
    await other.query('COMMIT');
    await first.query('COMMIT');
    assert.equal(await next, 2);
    await second.query('COMMIT');

    // A concurrent retry returns the original number and creates no second bill.
    await first.query('BEGIN');
    assert.equal(await issue(first, 'store', 'sale-replay'), 3);
    await second.query('BEGIN');
    const replay = issue(second, 'store', 'sale-replay');
    await assertBlocked(secondPid);
    await first.query('COMMIT');
    assert.equal(await replay, 3);
    await second.query('COMMIT');

    // A failed checkout releases its allocated number for the next sale.
    await first.query('BEGIN');
    assert.equal(await issue(first, 'store', 'rolled-back-sale'), 4);
    await second.query('BEGIN');
    const afterRollback = issue(second, 'store', 'sale-four');
    await assertBlocked(secondPid);
    await first.query('ROLLBACK');
    assert.equal(await afterRollback, 4);
    await second.query('COMMIT');

    await assert.rejects(issue(other, 'other', 'sale-one'), { code: '22023' });
    const { rows } = await setup.query(`
      SELECT s.series_key, s.last_number, count(b.sale_id)::int AS bills,
             count(DISTINCT b.bill_number)::int AS distinct_numbers
      FROM ${schema}.lite_review_bill_series s
      LEFT JOIN ${schema}.lite_review_bills b USING (series_key)
      GROUP BY s.series_key, s.last_number ORDER BY s.series_key
    `);
    assert.deepEqual(rows, [
      { series_key: 'other', last_number: 1, bills: 1, distinct_numbers: 1 },
      { series_key: 'store', last_number: 4, bills: 4, distinct_numbers: 4 },
    ]);
    const { rows: rolledBack } = await setup.query(
      `SELECT sale_id FROM ${schema}.lite_review_bills WHERE sale_id = 'rolled-back-sale'`,
    );
    assert.equal(rolledBack.length, 0);
  } finally {
    await Promise.all(clients.slice(1).map((client) => client.end().catch(() => {})));
    if (setup._connected) {
      await setup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await setup.end();
    }
  }
});
