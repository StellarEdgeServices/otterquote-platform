// gh-3896 (REVIEW 7393120625 finding F1): the deductible the parser read from a homeowner-uploaded estimate is written to claims.deductible_amount with the
// service-role client, and create-payment-intent later charges that column. The owner's ceiling is $25,000 ("$25,000 (Recommended)", ask issue #3959 comment
// 7391579333) and the column carries CHECK claims_deductible_amount_range (NULL, or > 0 and <= 25000), so a parsed value outside that range must be written
// as NULL (the dashboard then shows the "Add your deductible" card) instead of failing the whole parse write. Pure; no Deno API, no network.
// MAX_DEDUCTIBLE_USD must equal c_max_deductible in supabase/migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql (gh3896-deductible-range.test.ts checks).
export const MAX_DEDUCTIBLE_USD = 25000;

export interface ParsedDeductible {
  /** what to write to claims.deductible_amount: the value rounded to cents, or null */
  value: number | null;
  /** why a value was dropped (for the function's existing console.warn log); null when nothing was dropped */
  warning: string | null;
}

export function sanitizeParsedDeductible(raw: unknown): ParsedDeductible {
  if (raw === null || raw === undefined || raw === "") return { value: null, warning: null }; // the estimate states no deductible: unchanged behaviour
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n)) return { value: null, warning: `parsed deductible ${JSON.stringify(raw)} is not a number; wrote NULL` };
  const cents = Math.round(n * 100) / 100; // numeric(10,2) stores two decimals: test what will be stored, so 0.004 cannot become 0.00
  if (!(cents > 0)) return { value: null, warning: `parsed deductible ${n} is not greater than 0; wrote NULL` };
  if (cents > MAX_DEDUCTIBLE_USD) return { value: null, warning: `parsed deductible ${n} is above the ${MAX_DEDUCTIBLE_USD} maximum; wrote NULL` };
  return { value: cents, warning: null };
}
