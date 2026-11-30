// Replaces set_pairs_sheet with data/set_pairs_sheet.csv (the team's Pairing sheet: parent set SKU → child kurta / pant / dupatta SKUs).
// The dashboard's Sets tab uses this as the authoritative pairing where a set is present; the name+code rule covers the rest.
import fs from "node:fs";
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const text = fs.readFileSync(new URL("../data/set_pairs_sheet.csv", import.meta.url), "utf8");
const [head, ...lines] = text.trim().split(/\r?\n/);
const cols = head.split(",");
const parse = l => { const out=[]; let cur="", q=false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === "," && !q) { out.push(cur); cur=""; } else cur += ch; } out.push(cur); return out; };
const rows = lines.map(l => { const v = parse(l); const o = {}; cols.forEach((c,i) => o[c] = (v[i] ?? "") === "" ? null : v[i]); return o; }).filter(r => r.parent_sku);
const H = { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" };
let r = await fetch(`${SUPABASE_URL}/rest/v1/set_pairs_sheet?parent_sku=neq.__none__`, { method: "DELETE", headers: { ...H, Prefer: "return=minimal" } });
if (!r.ok) throw new Error(`clear: ${r.status} ${await r.text()}`);
for (let i = 0; i < rows.length; i += 500) {
  r = await fetch(`${SUPABASE_URL}/rest/v1/set_pairs_sheet?on_conflict=parent_sku`, { method: "POST", headers: { ...H, Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows.slice(i, i + 500)) });
  if (!r.ok) throw new Error(`set_pairs_sheet upsert: ${r.status} ${await r.text()}`);
}
r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/apply_set_pairs_sheet`, { method: "POST", headers: H, body: "{}" });
if (!r.ok) throw new Error(`apply_set_pairs_sheet: ${r.status} ${await r.text()}`);
console.log(`set_pairs_sheet: ${rows.length} rows loaded; manual pairs applied:`, await r.text());
