import assert from "node:assert/strict";
import test from "node:test";

import { markPaidInBranch, updateInBranch } from "../lib/deposit-mutations.ts";
import { fetchAllRows } from "../lib/paging.ts";
import { validateDeposit } from "../lib/validation.ts";

const BRANCH = "b0000000-0000-4000-8000-000000000001";
const OTHER_BRANCH = "b0000000-0000-4000-8000-000000000002";
const ID = "00000000-0000-4000-8000-000000000001";

/**
 * In-memory stand-in for the supabase-js query builder. It applies the same
 * filters PostgREST would (eq / is / lte / or / range / order), so the tests
 * check what actually gets written, not just which methods were called.
 */
function fakeSupabase(rows, { maxRows = Infinity } = {}) {
  const calls = [];
  const from = (table) => {
    const query = {
      table,
      kind: "select",
      values: null,
      filters: [],
      orders: [],
      range: null,
      single: false,
    };
    const builder = {
      select() {
        return builder;
      },
      update(values) {
        query.kind = "update";
        query.values = values;
        return builder;
      },
      eq(column, value) {
        query.filters.push((row) => row[column] === value);
        return builder;
      },
      is(column, value) {
        query.filters.push((row) => row[column] === value);
        return builder;
      },
      lte(column, value) {
        query.filters.push((row) => row[column] !== null && row[column] <= value);
        return builder;
      },
      or(expression) {
        const parts = expression.split(",").map((part) => {
          const [column, op, ...rest] = part.split(".");
          const value = rest.join(".");
          if (op === "is" && value === "null") return (row) => row[column] === null;
          if (op === "gte") return (row) => row[column] !== null && row[column] >= value;
          throw new Error(`unsupported or() filter: ${part}`);
        });
        query.filters.push((row) => parts.some((match) => match(row)));
        return builder;
      },
      order(column, { ascending }) {
        query.orders.push({ column, ascending });
        return builder;
      },
      range(start, end) {
        query.range = [start, end];
        return builder;
      },
      maybeSingle() {
        query.single = true;
        return builder;
      },
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    const run = () => {
      calls.push(query);
      let matched = rows.filter((row) => query.filters.every((f) => f(row)));
      if (query.kind === "update") {
        for (const row of matched) Object.assign(row, query.values);
        return { data: matched.map((row) => ({ id: row.id })), error: null };
      }
      if (query.single) return { data: matched[0] ?? null, error: null };
      for (const { column, ascending } of [...query.orders].reverse()) {
        matched = [...matched].sort((a, b) =>
          a[column] === b[column] ? 0 : (a[column] < b[column]) === ascending ? -1 : 1,
        );
      }
      if (query.range) {
        const [start, end] = query.range;
        matched = matched.slice(start, Math.min(end + 1, start + maxRows));
      }
      return { data: matched, error: null };
    };
    return builder;
  };
  return { client: { from }, calls };
}

const row = (overrides = {}) => ({
  id: ID,
  branch_id: BRANCH,
  full_name: "Ayaan Cabdi",
  phone: "+252 61 234 5678",
  deposit_cents: 100_000,
  deposit_date: "2026-10-01",
  duration_days: 30,
  paid_at: null,
  ...overrides,
});

const edit = (overrides = {}) => ({
  fullName: "Ayaan Cabdi",
  phone: "+252 61 234 5678",
  depositCents: 120_000,
  depositDate: "2026-10-01",
  durationDays: 45,
  ...overrides,
});

// ---------------------------------------------------------------- mark paid

test("marking paid records the payment date", async () => {
  const rows = [row()];
  const { client } = fakeSupabase(rows);
  const result = await markPaidInBranch(client, BRANCH, ID, "2026-10-31");
  assert.deepEqual(result, { ok: true, message: "toast.paid" });
  assert.equal(rows[0].paid_at, "2026-10-31");
});

test("a payment on the deposit day itself is allowed", async () => {
  const rows = [row()];
  const { client } = fakeSupabase(rows);
  const result = await markPaidInBranch(client, BRANCH, ID, "2026-10-01");
  assert.equal(result.ok, true);
  assert.equal(rows[0].paid_at, "2026-10-01");
});

test("a payment dated before the deposit is refused on the server", async () => {
  const rows = [row()];
  const { client } = fakeSupabase(rows);
  const result = await markPaidInBranch(client, BRANCH, ID, "2026-09-30");
  assert.deepEqual(result, {
    ok: false,
    message: "validation.paymentBeforeDeposit",
  });
  assert.equal(rows[0].paid_at, null);
});

test("paying twice keeps the first payment date and still reports success", async () => {
  const rows = [row({ paid_at: "2026-10-31" })];
  const { client } = fakeSupabase(rows);
  const result = await markPaidInBranch(client, BRANCH, ID, "2026-11-05");
  assert.deepEqual(result, { ok: true, message: "toast.paid" });
  assert.equal(rows[0].paid_at, "2026-10-31");
});

test("paying a deleted deposit says not found instead of 'paid'", async () => {
  const { client } = fakeSupabase([]);
  const result = await markPaidInBranch(client, BRANCH, ID, "2026-10-31");
  assert.deepEqual(result, { ok: false, message: "error.notFound" });
});

test("another branch's deposit cannot be paid and reads as not found", async () => {
  const rows = [row({ branch_id: OTHER_BRANCH })];
  const { client } = fakeSupabase(rows);
  const result = await markPaidInBranch(client, BRANCH, ID, "2026-10-31");
  assert.deepEqual(result, { ok: false, message: "error.notFound" });
  assert.equal(rows[0].paid_at, null);
});

// ---------------------------------------------------------------- edit

test("editing an unpaid deposit saves every field", async () => {
  const rows = [row()];
  const { client } = fakeSupabase(rows);
  const result = await updateInBranch(
    client,
    BRANCH,
    ID,
    edit({ depositDate: "2026-12-01" }),
  );
  assert.deepEqual(result, { ok: true, message: "toast.updated" });
  assert.equal(rows[0].deposit_cents, 120_000);
  assert.equal(rows[0].deposit_date, "2026-12-01");
  assert.equal(rows[0].duration_days, 45);
});

test("a paid deposit can still be corrected up to its payment date", async () => {
  const rows = [row({ paid_at: "2026-10-31" })];
  const { client } = fakeSupabase(rows);
  const result = await updateInBranch(
    client,
    BRANCH,
    ID,
    edit({ depositDate: "2026-10-31" }),
  );
  assert.equal(result.ok, true);
  assert.equal(rows[0].deposit_date, "2026-10-31");
  assert.equal(rows[0].paid_at, "2026-10-31");
});

test("a paid deposit's date cannot move past the day it was paid out", async () => {
  const rows = [row({ paid_at: "2026-10-31" })];
  const { client } = fakeSupabase(rows);
  const result = await updateInBranch(
    client,
    BRANCH,
    ID,
    edit({ depositDate: "2026-11-01" }),
  );
  assert.deepEqual(result, {
    ok: false,
    message: "validation.fixErrors",
    fields: { depositDate: "validation.depositAfterPayment" },
  });
  // Nothing was written, not even the other fields.
  assert.equal(rows[0].deposit_date, "2026-10-01");
  assert.equal(rows[0].deposit_cents, 100_000);
});

test("editing a deleted or other-branch deposit reads as not found", async () => {
  const rows = [row({ branch_id: OTHER_BRANCH })];
  const { client } = fakeSupabase(rows);
  const result = await updateInBranch(client, BRANCH, ID, edit());
  assert.deepEqual(result, { ok: false, message: "error.notFound" });
  assert.equal(rows[0].deposit_cents, 100_000);
});

// ---------------------------------------------------------------- form rule

test("the form flags a deposit date after the payment date", () => {
  const input = {
    fullName: "Ayaan Cabdi",
    phone: "+252 61 234 5678",
    depositAmount: "1000",
    depositDate: "2026-11-01",
    durationDays: "30",
  };
  const paid = validateDeposit(input, { paidAt: "2026-10-31" });
  assert.equal(paid.ok, false);
  assert.equal(paid.errors.depositDate, "validation.depositAfterPayment");

  assert.equal(validateDeposit(input, { paidAt: "2026-11-01" }).ok, true);
  assert.equal(validateDeposit(input, { paidAt: null }).ok, true);
  assert.equal(validateDeposit(input).ok, true);
});

// ---------------------------------------------------------------- paging

test("fetchAllRows reads past the PostgREST max-rows cap", async () => {
  const rows = Array.from({ length: 2350 }, (_, i) => ({
    id: `id-${String(i).padStart(5, "0")}`,
    created_at: `2026-10-${String((i % 28) + 1).padStart(2, "0")}`,
  }));
  const { client, calls } = fakeSupabase(rows, { maxRows: 1000 });
  const page = (from, to) =>
    client
      .from("money_deposits")
      .select("*")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

  // What a single request used to return:
  const single = await page(0, 9999);
  assert.equal(single.data.length, 1000);

  calls.length = 0;
  const { data, error } = await fetchAllRows(page);
  assert.equal(error, null);
  assert.equal(data.length, 2350);
  assert.equal(new Set(data.map((r) => r.id)).size, 2350);
  assert.equal(calls.length, 4); // 3 full pages + the empty one that ends it
});

test("fetchAllRows copes with a max-rows smaller than its page size", async () => {
  const rows = Array.from({ length: 450 }, (_, i) => ({ id: i }));
  const { client } = fakeSupabase(rows, { maxRows: 100 });
  const { data } = await fetchAllRows((from, to) =>
    client.from("t").select("*").order("id", { ascending: true }).range(from, to),
  );
  assert.deepEqual(
    data.map((r) => r.id),
    rows.map((r) => r.id),
  );
});

test("fetchAllRows returns the error from a failing page", async () => {
  let n = 0;
  const result = await fetchAllRows(async () => {
    n += 1;
    return n === 1
      ? { data: [{ id: 1 }], error: null }
      : { data: null, error: { message: "boom" } };
  });
  assert.deepEqual(result, { data: null, error: { message: "boom" } });
});
