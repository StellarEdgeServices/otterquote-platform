#!/usr/bin/env bash
# gh-3896: run the claims money-column guard proof on a THROWAWAY Postgres. Never point this at production.
# UNEXECUTED at authoring (no psql on the authoring host); run before APPLY-REVIEW.
# Usage: PGHOST=... PGPORT=... PGUSER=postgres bash supabase/tests/gh3896_claims_money_columns_guard_proof_run.sh [outdir]
# Fresh database: TODAY (no guard, negative controls ACCEPTED) -> AFTER (forward applied) -> ROLLBACK (must print what TODAY printed).
# Also runs with gh2710 applied first, to show the two triggers coexist. Exit 0 only if every check passes.
set -uo pipefail
cd "$(dirname "$0")/../.."
OUT="${1:-$(mktemp -d)}"; mkdir -p "$OUT"
T=supabase/tests
FWD=supabase/migrations_drafts/gh3896_claims_money_columns_guard.sql
RB=supabase/migrations_rollbacks/gh3896_claims_money_columns_guard_rollback.sql
G2710=supabase/migrations_drafts/gh2710_claims_fee_stripe_columns_guard.sql
rc=0
fail() { echo "EXPECT FAIL: $*"; rc=1; }
run_case() {
  local name="$1" pre="$2" DB="gh3896_${1,,}_proof"
  psql -q -d postgres -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB" || exit 2
  psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$T/gh2519_gh2564_throwaway_schema.sql" >/dev/null || exit 2
  [ -n "$pre" ] && { psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$pre" >/dev/null || fail "$name: pre-apply failed"; }
  pass() { psql -q -At -d "$DB" -f "$T/gh3896_claims_money_columns_guard_proof.sql" > "$OUT/$name-$1.txt" 2> "$OUT/$name-$1.err"; echo "== $name $1"; cat "$OUT/$name-$1.txt"; grep -q 'undo: gh3896 proof rolled back' "$OUT/$name-$1.err" || fail "$name $1: proof did not end in its RAISE undo"; }
  pass 1-TODAY
  psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$FWD" >/dev/null || fail "$name: forward failed"
  pass 2-AFTER
  psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$RB" >/dev/null || fail "$name: rollback failed"
  pass 3-ROLLBACK
  for k in U1 U2 U3 U4 U5 U9 I1 I2 I3 I4 S1 S2 S3 A1 I5 I6 U7 U8; do grep -q "^$k .*ACCEPTED" "$OUT/$name-1-TODAY.txt" || fail "$name: $k must be ACCEPTED today"; done
  for k in U1 U2 U3 U4 U5 U6 U6b I1 I2 I3 I4; do grep -q "^$k .*REJECTED 42501" "$OUT/$name-2-AFTER.txt" || fail "$name: $k must be REJECTED 42501 after"; done
  for k in U7 U8 U9 S1 S2 S3 A1 I5 I6; do grep -q "^$k .*ACCEPTED" "$OUT/$name-2-AFTER.txt" || fail "$name: $k must be ACCEPTED after"; done
  grep -q '^END .*: 0$' "$OUT/$name-2-AFTER.txt" || fail "$name: owner claims must hold no forged value after"
  diff <(sed '/^GUARD /d' "$OUT/$name-1-TODAY.txt") <(sed '/^GUARD /d' "$OUT/$name-3-ROLLBACK.txt") >/dev/null && echo "$name: ROLLBACK matches TODAY (GUARD line excluded)" || fail "$name: ROLLBACK differs from TODAY"
}
run_case ALONE ""
run_case WITH2710 "$G2710"
echo "EXIT=$rc"; exit $rc
