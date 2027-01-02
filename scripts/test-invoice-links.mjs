// Run with Node 22.13+ using node --experimental-strip-types scripts/test-invoice-links.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { nepalOperatingDayBounds } from "../src/lib/time.ts";
import { requiresInvoiceLinks, sameInvoiceLink } from "../src/modules/reports/invoice-policy.ts";

assert.equal(requiresInvoiceLinks(undefined), false);
assert.equal(requiresInvoiceLinks("false"), false);
assert.equal(requiresInvoiceLinks("true"), true);
assert.throws(() => requiresInvoiceLinks("yes"));
const prior = { source: "POS/1", external: "INV-123" };
assert(sameInvoiceLink(prior, "POS/1", "INV-123"));
assert(!sameInvoiceLink(prior, "POS/2", "INV-123"));
assert(!sameInvoiceLink(prior, "POS/1", "INV-124"));
const { end } = nepalOperatingDayBounds("2027-01-01");
assert.equal(end.toISOString(), "2027-01-01T18:15:00.000Z");

// Exercise the actual count subquery with ISO UTC timestamps and SQLite placeholders.
const books = readFileSync(new URL("../src/modules/reports/books.ts", import.meta.url), "utf8");
const sql = books.match(/\((SELECT count\(\*\)::int FROM finance_documents d[^;]+?)\) unlinked,/)[1]
  .replace("::int", "").replace("${end}", "?");
const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE finance_documents(source TEXT PRIMARY KEY, occurred TEXT);
  CREATE TABLE InvoiceLink(source TEXT PRIMARY KEY, external TEXT UNIQUE);
  INSERT INTO finance_documents VALUES
    ('POS/1','2026-12-20T12:00:00.000Z'),
    ('COD/2','2027-01-01T18:14:59.999Z'),
    ('RETURN/3','2027-01-01T18:14:00.000Z'),
    ('POS/4','2027-01-01T18:15:00.000Z');
`);
const count = () => Object.values(db.prepare(sql).get(end.toISOString()))[0];
assert.equal(count(), 3);
db.exec("INSERT INTO InvoiceLink VALUES ('POS/1','INV-123'),('RETURN/3','CN-2')");
assert.equal(count(), 1);
db.exec("INSERT INTO InvoiceLink VALUES ('COD/2','INV-125')");
assert.equal(count(), 0);
db.close();
console.log("11 invoice reconciliation checks passed");
