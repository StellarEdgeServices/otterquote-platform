// gh-3895 -- static checks on the DRAFT migration that revokes the supabase_admin default anon EXECUTE on new public functions.
// Needs --allow-read=supabase/migrations_drafts,supabase/migrations_rollbacks (CI grants both).
import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";

const SQL_URL = new URL("../../migrations_drafts/gh3895_supabase_admin_default_no_anon_execute.sql", import.meta.url);
const ROLLBACK_URL = new URL("../../migrations_rollbacks/gh3895_supabase_admin_default_no_anon_execute_rollback.sql", import.meta.url);

const stripComments = (sql: string) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const norm = (s: string) => s.replace(/\s+/g, " ");

/** Problems with the forward file; empty = it meets the gh-3895 rails. */
export function lintForward(sql: string): string[] {
  const code = norm(stripComments(sql));
  const head = sql.split("\n").slice(0, 12).join("\n");
  const bad: string[] = [];
  if (!/ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;/.test(code)) bad.push("missing the supabase_admin / public / anon REVOKE");
  if (!/ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;/.test(code)) bad.push("missing the supabase_admin PUBLIC REVOKE");
  if (/ON (TABLES|SEQUENCES)/i.test(code)) bad.push("tables/sequences defaults must stay out of this draft");
  if (/GRANT\s+(EXECUTE|ALL|SELECT)\b/i.test(code)) bad.push("a forward that revokes must not GRANT");
  if (/REVOKE[^;]*ON FUNCTION\s/i.test(code)) bad.push("no per-function REVOKE: the audit marks none of the ten UNSAFE for anon");
  if (!/%anon=X%/.test(code) || !/aclexplode/.test(code)) bad.push("missing the in-migration closes-on assertion");
  if (!/STATUS \(gh-1438, as of [^)]+\):\s*NOT APPLIED/.test(head)) bad.push("header must say NOT APPLIED within the first 12 lines");
  if (!/EVIDENCE:/.test(head) || !/REPO COPY:/.test(head) || !/DO NOT RUN FROM THIS DIRECTORY/.test(head)) bad.push("missing status-check header lines");
  if (!/may refuse|MAY NOT BE APPLICABLE/i.test(sql) || !/UNCONFIRMED/.test(sql)) bad.push("header must say the platform may refuse and that this is unconfirmed");
  if (!/new-table-truncate-revoke-check\.py/.test(sql) || !/#3262/.test(sql)) bad.push("header must name plan B (the #3262 CI gate)");
  if (!/^BEGIN;/m.test(code) && !/BEGIN;/.test(code)) bad.push("missing BEGIN");
  if (!/COMMIT;/.test(code)) bad.push("missing COMMIT");
  return bad;
}

/** Problems with the rollback; empty = it restores exactly what the forward removes. */
export function lintRollback(sql: string): string[] {
  const code = norm(stripComments(sql));
  const bad: string[] = [];
  if (!/ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon;/.test(code)) bad.push("rollback must re-grant anon in the supabase_admin public default");
  if (!/ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin GRANT EXECUTE ON FUNCTIONS TO PUBLIC;/.test(code)) bad.push("rollback must re-grant PUBLIC");
  if (/\bREVOKE\b/i.test(code)) bad.push("rollback must not REVOKE");
  return bad;
}

Deno.test("gh3895 forward draft: ALTER DEFAULT PRIVILEGES revokes, NOT APPLIED header, plan B named", async () => {
  assertEquals(lintForward(await Deno.readTextFile(SQL_URL)), []);
});

Deno.test("gh3895 rollback restores the removed defaults", async () => {
  assertEquals(lintRollback(await Deno.readTextFile(ROLLBACK_URL)), []);
});

Deno.test("gh3895 negative controls: the lints reject broken files", async () => {
  const fwd = await Deno.readTextFile(SQL_URL);
  const noAnon = fwd.replace("IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;", "IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM nobody;");
  assert(lintForward(noAnon).includes("missing the supabase_admin / public / anon REVOKE"));
  const applied = fwd.replace("as of 2026-12-02T18:29:46Z): NOT APPLIED", "as of 2026-12-02T18:29:46Z): APPLIED");
  assert(lintForward(applied).some((p) => p.startsWith("header must say NOT APPLIED")));
  const withTables = fwd + "\nALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON TABLES FROM anon;\n";
  assert(lintForward(withTables).some((p) => p.startsWith("tables/sequences")));
  const rb = await Deno.readTextFile(ROLLBACK_URL);
  assert(lintRollback(rb.replace("TO anon;", "TO nobody;")).length > 0);
});
