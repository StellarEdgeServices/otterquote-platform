// gh-3895 -- static checks on the DRAFT migration that revokes anon EXECUTE from the two SECURITY DEFINER contractor-directory RPCs that have no logged-out caller.
// Needs --allow-read=supabase/migrations_drafts,supabase/migrations_rollbacks (CI grants both).
import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";

const SQL_URL = new URL("../../migrations_drafts/gh3895_revoke_anon_execute_contractor_directory_rpcs.sql", import.meta.url);
const ROLLBACK_URL = new URL("../../migrations_rollbacks/gh3895_revoke_anon_execute_contractor_directory_rpcs_rollback.sql", import.meta.url);

// group (a): no logged-out caller on main (#3895 audit). Every other anon-executable SECURITY DEFINER function has a live anon caller and must NOT be touched here.
const GROUP_A = ["get_contractors_public()", "get_contractor_licenses_public(uuid[])"];
const GROUP_B = [
  "get_lead_prefill", "get_referral_agents_public", "is_admin_email", "register_partner",
  "resolve_partner_slug", "set_lead_role", "track_referral_click", "update_lead_contact",
];

const stripComments = (sql: string) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const norm = (s: string) => s.replace(/\s+/g, " ");
const esc = (s: string) => s.replace(/[()[\]]/g, "\\$&");

/** Problems with the forward file; empty = it meets the gh-3895 rails. */
export function lintForward(sql: string): string[] {
  const code = norm(stripComments(sql));
  const head = sql.split("\n").slice(0, 12).join("\n");
  const bad: string[] = [];
  for (const f of GROUP_A) {
    if (!new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${esc(f)} FROM PUBLIC, anon;`).test(code)) bad.push(`missing REVOKE ... FROM PUBLIC, anon for ${f}`);
    if (!new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${esc(f)} TO authenticated, service_role;`).test(code)) bad.push(`missing explicit GRANT to authenticated, service_role for ${f}`);
  }
  for (const b of GROUP_B) if (new RegExp(`\\b${b}\\b`).test(code)) bad.push(`group (b) function ${b} has a logged-out caller and must not be touched`);
  if (/ALTER DEFAULT PRIVILEGES/i.test(code)) bad.push("no ALTER DEFAULT PRIVILEGES: the migration role cannot run it for supabase_admin and a refusal would roll back the REVOKEs");
  if (/FROM PUBLIC;/.test(code) && !/ON FUNCTION public\./.test(code)) bad.push("no global REVOKE FROM PUBLIC");
  if (/GRANT EXECUTE ON FUNCTION \S+ TO [^;]*\b(anon|PUBLIC)\b/.test(code)) bad.push("a forward that revokes anon must not GRANT to anon or PUBLIC");
  if (!/aclexplode/.test(code) || !/has_function_privilege\('anon'/.test(code)) bad.push("missing the in-migration assertion");
  if (!/STATUS \(gh-1438, as of [^)]+\):\s*NOT APPLIED/.test(head)) bad.push("header must say NOT APPLIED within the first 12 lines");
  if (!/EVIDENCE:/.test(head) || !/REPO COPY:/.test(head) || !/DO NOT RUN FROM THIS DIRECTORY/.test(head)) bad.push("missing status-check header lines");
  if (!/^BEGIN;/m.test(code) && !/BEGIN;/.test(code)) bad.push("missing BEGIN");
  if (!/COMMIT;/.test(code)) bad.push("missing COMMIT");
  return bad;
}

/** Problems with the rollback; empty = it restores the ACL read from production, entry order included. */
export function lintRollback(sql: string): string[] {
  const code = norm(stripComments(sql));
  const bad: string[] = [];
  for (const f of GROUP_A) {
    for (const role of ["service_role", "anon", "authenticated"]) {
      if (!new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${esc(f)} TO ${role};`).test(code)) bad.push(`rollback must re-grant ${role} on ${f}`);
    }
    const order = ["service_role", "anon", "authenticated"].map((r) => code.indexOf(`public.${f} TO ${r};`));
    if (order.some((i) => i < 0) || !(order[0] < order[1] && order[1] < order[2])) bad.push(`rollback must grant service_role, anon, authenticated in that order on ${f}`);
  }
  if (/\bPUBLIC\b[^;]*;/.test(code.replace(/REVOKE[^;]*;/g, ""))) bad.push("rollback must not grant PUBLIC (no PUBLIC entry existed)");
  return bad;
}

Deno.test("gh3895 forward draft: per-function REVOKE for group (a) only, no default-privileges statement, NOT APPLIED header", async () => {
  assertEquals(lintForward(await Deno.readTextFile(SQL_URL)), []);
});

Deno.test("gh3895 rollback restores today's ACL entries in order", async () => {
  assertEquals(lintRollback(await Deno.readTextFile(ROLLBACK_URL)), []);
});

Deno.test("gh3895 negative controls: the lints reject broken files", async () => {
  const fwd = await Deno.readTextFile(SQL_URL);
  assert(lintForward(fwd.replace("REVOKE EXECUTE ON FUNCTION public.get_contractors_public() FROM PUBLIC, anon;", "")).some((p) => p.startsWith("missing REVOKE")));
  assert(lintForward(fwd + "\nREVOKE EXECUTE ON FUNCTION public.is_admin_email() FROM anon;\n").some((p) => p.includes("is_admin_email")));
  assert(lintForward(fwd + "\nALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;\n").some((p) => p.startsWith("no ALTER DEFAULT")));
  assert(lintForward(fwd.replace("as of 2026-12-02T20:49:37Z): NOT APPLIED", "as of 2026-12-02T20:49:37Z): APPLIED")).some((p) => p.startsWith("header must say NOT APPLIED")));
  const rb = await Deno.readTextFile(ROLLBACK_URL);
  assert(lintRollback(rb.replace("get_contractors_public() TO anon;", "get_contractors_public() TO nobody;")).length > 0);
});
