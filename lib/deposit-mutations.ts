import type { SupabaseClient } from "@supabase/supabase-js";

import type { ActionResult } from "@/lib/types";
import type { ValidatedDeposit } from "@/lib/validation";

/**
 * Deposit writes that must keep `paid_at` and `deposit_date` consistent.
 *
 * The rule is simple — a deposit cannot be paid out before it was made — but
 * the browser check alone does not enforce it: a stale tab, a second admin or a
 * crafted request can still reach the server action. Each write therefore puts
 * the rule into the UPDATE's own WHERE clause, so it holds atomically against
 * the row as it is in the database right now, and only when nothing was
 * written does it read the row back to say *why*.
 *
 * Kept free of `next/*` imports so the unit tests can run it against a fake
 * query builder.
 */

/**
 * Same value as DEPOSITS_TABLE in lib/supabase.ts. Not imported from there:
 * that module loads supabase-js at runtime, and CI runs `npm test` without
 * installing dependencies.
 */
const DEPOSITS_TABLE = "money_deposits";

type StateRow = { deposit_date: string; paid_at: string | null };

async function readState(
  supabase: SupabaseClient,
  id: string,
  branchId: string,
): Promise<{ ok: true; row: StateRow | null } | { ok: false }> {
  const { data, error } = await supabase
    .from(DEPOSITS_TABLE)
    .select("deposit_date, paid_at")
    .eq("id", id)
    .eq("branch_id", branchId)
    .maybeSingle();
  if (error) {
    console.error("[money] deposit state read failed:", error.message);
    return { ok: false };
  }
  return { ok: true, row: (data as StateRow | null) ?? null };
}

/**
 * Records the payout date. `paymentDate` must already be a valid ISO date.
 *
 * - Already paid: a no-op that keeps the original date (repeat confirmations
 *   from a double click or a second tab are harmless), reported as success.
 * - Deleted, or another branch's id: "not found" — previously this also said
 *   "marked as paid".
 * - Payment date before the deposit date: rejected.
 */
export async function markPaidInBranch(
  supabase: SupabaseClient,
  branchId: string,
  id: string,
  paymentDate: string,
): Promise<ActionResult> {
  const { data, error } = await supabase
    .from(DEPOSITS_TABLE)
    .update({ paid_at: paymentDate })
    .eq("id", id)
    .eq("branch_id", branchId)
    .is("paid_at", null)
    .lte("deposit_date", paymentDate)
    .select("id");

  if (error) {
    console.error("[money] markDepositPaid failed:", error.message);
    return { ok: false, message: "error.generic" };
  }
  if (data && data.length > 0) return { ok: true, message: "toast.paid" };

  const state = await readState(supabase, id, branchId);
  if (!state.ok) return { ok: false, message: "error.generic" };
  if (!state.row) return { ok: false, message: "error.notFound" };
  if (state.row.paid_at) return { ok: true, message: "toast.paid" };
  if (paymentDate < state.row.deposit_date) {
    return { ok: false, message: "validation.paymentBeforeDeposit" };
  }
  // The row changed between the update and the read (another admin edited
  // it). Nothing was written; let the user retry against fresh data.
  return { ok: false, message: "error.generic" };
}

/**
 * Saves an edit. A paid deposit can still be corrected, but its deposit date
 * may not move past the date it was paid out.
 */
export async function updateInBranch(
  supabase: SupabaseClient,
  branchId: string,
  id: string,
  value: ValidatedDeposit,
): Promise<ActionResult> {
  const { fullName, phone, depositCents, depositDate, durationDays } = value;

  // depositDate is a validated YYYY-MM-DD string, so it is safe inside the
  // PostgREST filter expression.
  const { data, error } = await supabase
    .from(DEPOSITS_TABLE)
    .update({
      full_name: fullName,
      phone,
      deposit_cents: depositCents,
      deposit_date: depositDate,
      duration_days: durationDays,
    })
    .eq("id", id)
    .eq("branch_id", branchId)
    .or(`paid_at.is.null,paid_at.gte.${depositDate}`)
    .select("id");

  if (error) {
    console.error("[money] updateDeposit failed:", error.message);
    return { ok: false, message: "error.generic" };
  }
  if (data && data.length > 0) return { ok: true, message: "toast.updated" };

  const state = await readState(supabase, id, branchId);
  if (!state.ok) return { ok: false, message: "error.generic" };
  if (!state.row) return { ok: false, message: "error.notFound" };
  if (state.row.paid_at && state.row.paid_at < depositDate) {
    return {
      ok: false,
      message: "validation.fixErrors",
      fields: { depositDate: "validation.depositAfterPayment" },
    };
  }
  return { ok: false, message: "error.generic" };
}
