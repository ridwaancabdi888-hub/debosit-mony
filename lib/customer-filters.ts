import { deriveStatus, isDueSoon } from "./status.ts";
import type { Deposit } from "@/lib/types";

/**
 * Pure filtering rules for the Customers list, kept out of the component so
 * they can be unit-tested and shared with the dashboard's deep links.
 *
 *   all      every customer
 *   overdue  unpaid and past the due date
 *   due_soon unpaid and due within the next 7 days, today included
 *            (the same rule as the dashboard's "Payments Due Soon" card)
 *   unpaid   every deposit not yet paid out (the dashboard's "Active" count)
 *   paid     paid out
 */
export const STATUS_FILTERS = [
  "all",
  "overdue",
  "due_soon",
  "unpaid",
  "paid",
] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number];

/**
 * Reads the `?status=` URL parameter. Anything unknown, repeated or missing
 * falls back to "all", so a stale or hand-edited link never hides customers.
 */
export function parseStatusFilter(
  raw: string | string[] | undefined | null,
): StatusFilter {
  if (typeof raw !== "string") return "all";
  return (STATUS_FILTERS as readonly string[]).includes(raw)
    ? (raw as StatusFilter)
    : "all";
}

export function matchesStatusFilter(
  deposit: Deposit,
  filter: StatusFilter,
  today: string,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "paid":
      return Boolean(deposit.paidAt);
    case "unpaid":
      return !deposit.paidAt;
    case "overdue":
      return deriveStatus(deposit, today) === "overdue";
    case "due_soon":
      return isDueSoon(deposit, today);
  }
}

/** Matches on name or phone number. */
export function matchesQuery(deposit: Deposit, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (deposit.fullName.toLowerCase().includes(needle)) return true;
  if (deposit.phone.toLowerCase().includes(needle)) return true;

  // Digits-only fallback so "252611" still finds "+252 61 1234567".
  // Only for queries that contain no letters: otherwise the stray digits in a
  // name like "E2E" would reduce to "2" and match nearly every phone number.
  if (/\p{L}/u.test(needle)) return false;
  const needleDigits = needle.replace(/\D/g, "");
  return (
    needleDigits.length >= 3 &&
    deposit.phone.replace(/\D/g, "").includes(needleDigits)
  );
}

/** How many customers each filter would show, for the filter chip counts. */
export function countByStatusFilter(
  deposits: readonly Deposit[],
  today: string,
): Record<StatusFilter, number> {
  const counts = Object.fromEntries(
    STATUS_FILTERS.map((filter) => [filter, 0]),
  ) as Record<StatusFilter, number>;

  for (const deposit of deposits) {
    for (const filter of STATUS_FILTERS) {
      if (matchesStatusFilter(deposit, filter, today)) counts[filter] += 1;
    }
  }
  return counts;
}

export function filterDeposits(
  deposits: readonly Deposit[],
  { query, status, today }: { query: string; status: StatusFilter; today: string },
): Deposit[] {
  return deposits.filter(
    (deposit) =>
      matchesStatusFilter(deposit, status, today) &&
      matchesQuery(deposit, query),
  );
}
