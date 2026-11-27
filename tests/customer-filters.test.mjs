import assert from "node:assert/strict";
import test from "node:test";

import {
  STATUS_FILTERS,
  countByStatusFilter,
  filterDeposits,
  matchesQuery,
  matchesStatusFilter,
  parseStatusFilter,
} from "../lib/customer-filters.ts";

const makeDeposit = (overrides = {}) => ({
  id: "00000000-0000-4000-8000-000000000001",
  fullName: "Ayaan Cabdi",
  phone: "+252 61 234 5678",
  depositCents: 100_000,
  depositDate: "2026-10-01",
  durationDays: 30,
  dueDate: "2026-10-31",
  grossReturnCents: 145_000,
  brokerFeeCents: 10_000,
  netReturnCents: 135_000,
  profitCents: 35_000,
  paidAt: null,
  createdAt: "2026-10-01T08:00:00.000Z",
  ...overrides,
});

// Customer-list filters. "today" is 2026-10-20 throughout.
const FILTER_TODAY = "2026-10-20";
const filterFixtures = () => [
  makeDeposit({ id: "overdue", fullName: "Overdue Omar", phone: "+252 61 111 1111", dueDate: "2026-10-19" }),
  makeDeposit({ id: "today", fullName: "Today Tahliil", phone: "+252 61 222 2222", dueDate: "2026-10-20" }),
  makeDeposit({ id: "week", fullName: "Week Warsame", phone: "+252 61 333 3333", dueDate: "2026-10-27" }),
  makeDeposit({ id: "later", fullName: "Later Layla", phone: "+252 61 444 4444", dueDate: "2026-10-28" }),
  makeDeposit({ id: "paid", fullName: "Paid Pilar", phone: "+252 61 555 5555", dueDate: "2026-10-19", paidAt: "2026-10-18T10:00:00.000Z" }),
];
const ids = (list) => list.map((deposit) => deposit.id);

test("status filter parsing accepts known values and falls back to all", () => {
  for (const filter of STATUS_FILTERS) assert.equal(parseStatusFilter(filter), filter);
  assert.equal(parseStatusFilter(undefined), "all");
  assert.equal(parseStatusFilter(null), "all");
  assert.equal(parseStatusFilter(""), "all");
  assert.equal(parseStatusFilter("OVERDUE"), "all");
  assert.equal(parseStatusFilter("deleted"), "all");
  assert.equal(parseStatusFilter(["overdue", "paid"]), "all");
});

test("status filters select the documented customers", () => {
  const deposits = filterFixtures();
  const pick = (status) =>
    ids(deposits.filter((d) => matchesStatusFilter(d, status, FILTER_TODAY)));

  assert.deepEqual(pick("all"), ["overdue", "today", "week", "later", "paid"]);
  // A paid deposit past its due date is settled, not overdue.
  assert.deepEqual(pick("overdue"), ["overdue"]);
  // Today through seven days ahead; day eight and paid deposits are excluded.
  assert.deepEqual(pick("due_soon"), ["today", "week"]);
  assert.deepEqual(pick("unpaid"), ["overdue", "today", "week", "later"]);
  assert.deepEqual(pick("paid"), ["paid"]);
});

test("status filter counts agree with the dashboard figures", () => {
  const deposits = filterFixtures();
  const counts = countByStatusFilter(deposits, FILTER_TODAY);
  assert.deepEqual(counts, { all: 5, overdue: 1, due_soon: 2, unpaid: 4, paid: 1 });

  for (const filter of STATUS_FILTERS) {
    const shown = filterDeposits(deposits, { query: "", status: filter, today: FILTER_TODAY });
    assert.equal(shown.length, counts[filter], filter);
  }
  assert.deepEqual(countByStatusFilter([], FILTER_TODAY), {
    all: 0, overdue: 0, due_soon: 0, unpaid: 0, paid: 0,
  });
});

test("customer search matches names, phones and digit-only queries", () => {
  const deposit = makeDeposit({ fullName: "Ayaan Cabdi", phone: "+252 61 234 5678" });
  assert.equal(matchesQuery(deposit, ""), true);
  assert.equal(matchesQuery(deposit, "   "), true);
  assert.equal(matchesQuery(deposit, "  aYaAn "), true);
  assert.equal(matchesQuery(deposit, "+252 61"), true);
  assert.equal(matchesQuery(deposit, "25261234"), true);
  assert.equal(matchesQuery(deposit, "252-612-345"), true);
  // Too few digits to be meaningful, and letters disable the digit fallback.
  assert.equal(matchesQuery(deposit, "2-6"), false);
  assert.equal(matchesQuery(deposit, "E2E5678"), false);
  assert.equal(matchesQuery(deposit, "Hodan"), false);
});

test("search and status filter combine instead of replacing each other", () => {
  const deposits = filterFixtures();
  const run = (query, status) =>
    ids(filterDeposits(deposits, { query, status, today: FILTER_TODAY }));

  assert.deepEqual(run("w", "due_soon"), ["week"]);
  assert.deepEqual(run("pilar", "unpaid"), []);
  assert.deepEqual(run("pilar", "paid"), ["paid"]);
  assert.deepEqual(run("61 111", "overdue"), ["overdue"]);
  assert.deepEqual(run("61 111", "due_soon"), []);
});
