// Data gateway for the Sales · Replenishment · Production dashboard.
// The caller sends their Mulmul Threads sign-in token. This function asks the Threads database whether that
// person may open the "sales" dashboard and, only if so, runs one of a fixed list of read-only requests
// against this project with the service key. It does its own authentication, so the platform JWT check is off.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const THREADS_URL = "https://zcnthnhdwdtxalijrcik.supabase.co";
const THREADS_KEY = "sb_publishable_FWivcWTl1QYFEXl5A6akMA_V2hbQcSD"; // public key of the Threads project
const DASHBOARD = "sales";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const ORIGINS = new Set(["https://aryan-arya05.github.io", "https://sales.mulmul.co", "https://threads.mulmul.co", "https://home.mulmul.co"]);
const RPCS = new Set(["dashboard_inward_stores", "dashboard_inwards", "dashboard_period", "dashboard_period_daily", "dashboard_products",
  "dashboard_stock_aging", "dashboard_stock_aging_detail", "dashboard_stock_intransit", "dashboard_stock_transfers",
  "dashboard_store_totals", "dashboard_stores", "dashboard_weekly", "dashboard_dist_overview_cached", "dashboard_dist_plan",
  "dashboard_store", "dashboard_store_matrix", "dashboard_sku_store_matrix", "dashboard_sets", "dashboard_set_fill", "dashboard_set_pairs", "dashboard_stock_transfer_skus", "dashboard_activity_list",
  "dashboard_forecast", "dashboard_data_health", "dashboard_dispatch_alerts"]);
const VIEWS = new Set(["v_daily_style_colour", "v_size_style_colour", "v_stock_sku", "v_store_style_colour", "v_weekly_style_colour",
  "v_replenishment_formula", "v_launch_summary", "sync_state", "settings"]);
const SNAPS = new Set(["launches", "products", "replenishment", "store_totals", "sync", "weekly"]);

function cors(req: Request) {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(o) ? o : "https://aryan-arya05.github.io",
    "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
function reply(req: Request, status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(req), ...extra },
  });
}

// Remember each token's answer for a minute so one page load does not ask Threads a dozen times.
const seen = new Map<string, { ok: boolean; until: number }>();
async function mayOpen(token: string): Promise<"yes" | "no" | "signin"> {
  const hit = seen.get(token);
  if (hit && hit.until > Date.now()) return hit.ok ? "yes" : "no";
  const r = await fetch(`${THREADS_URL}/rest/v1/rpc/can_open_dashboard`, {
    method: "POST",
    headers: { apikey: THREADS_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ d: DASHBOARD }),
  });
  if (r.status === 401 || r.status === 403) { await r.body?.cancel(); return "signin"; }
  if (!r.ok) { await r.body?.cancel(); throw new Error(`access check failed (${r.status})`); }
  const ok = (await r.json()) === true;
  if (seen.size > 500) seen.clear();
  seen.set(token, { ok, until: Date.now() + 60_000 });
  return ok ? "yes" : "no";
}

const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` };

// Who is calling: read the email/sub claims from the Threads token (already validated by can_open_dashboard above).
function whoIs(token: string): { email: string | null; id: string | null } {
  try {
    const p = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return { email: p.email ?? p.user_metadata?.email ?? null, id: p.sub ?? null };
  } catch { return { email: null, id: null }; }
}
// Activity log: every data request and every explicit page event, with who / what / when. Fire-and-forget.
const SKIP_LOG = new Set(["whoami"]);
function logActivity(row: Record<string, unknown>) {
  fetch(`${SB_URL}/rest/v1/dashboard_activity`, { method: "POST", headers: { ...svc, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(row) })
    .then(r => r.body?.cancel()).catch(() => {});
}
// Keep only small, meaningful bits of the arguments (no bulky payloads).
function brief(a: unknown): unknown {
  if (a == null) return null;
  if (Array.isArray(a)) return a.length > 12 ? { count: a.length, first: a.slice(0, 5) } : a;
  if (typeof a === "object") { const o: Record<string, unknown> = {}; for (const [k, v] of Object.entries(a as Record<string, unknown>)) o[k] = brief(v); return o; }
  if (typeof a === "string") return a.length > 300 ? a.slice(0, 300) + "…" : a;
  return a;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return reply(req, 405, { error: "POST only" });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token || token.split(".").length !== 3) return reply(req, 401, { error: "Sign in with your Mulmul Threads account.", code: "signin" });
  let who: "yes" | "no" | "signin";
  try { who = await mayOpen(token); } catch (e) { return reply(req, 503, { error: String((e as Error).message) }); }
  if (who === "signin") return reply(req, 401, { error: "Your sign-in has expired. Sign in again.", code: "signin" });
  if (who === "no") return reply(req, 403, { error: "This dashboard has not been shared with you.", code: "no_access" });

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return reply(req, 400, { error: "Body must be JSON" }); }
  const op = String(b.op ?? "");
  const me = whoIs(token); const t0 = Date.now(); const origin = req.headers.get("origin") ?? null;
  const log = (action: string, name: string | null, detail: unknown, ok = true) =>
    logActivity({ user_email: me.email, user_id: me.id, action, name, detail: brief(detail), ms: Date.now() - t0, ok, origin });
  try {
    if (op === "whoami") return reply(req, 200, { ok: true });

    if (op === "log") {   // explicit page events: tab opened, export, filter applied, drawer opened
      const ev = String(b.event ?? "").slice(0, 60); if (!ev) return reply(req, 400, { error: "event required" });
      log(ev, b.name ? String(b.name).slice(0, 120) : null, b.detail);
      return reply(req, 200, { ok: true });
    }

    if (op === "rpc") {
      const name = String(b.name ?? "");
      if (!RPCS.has(name)) return reply(req, 400, { error: "Unknown request" });
      const r = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, { method: "POST", headers: { ...svc, "Content-Type": "application/json" }, body: JSON.stringify(b.args ?? {}) });
      const text = await r.text(); log("query", name, b.args ?? {}, r.ok);
      return reply(req, r.status, text);
    }

    if (op === "rest") {
      const path = String(b.path ?? "");
      const view = path.split("?")[0];
      if (!VIEWS.has(view) || /[\r\n]/.test(path) || /select=[^&]*\(/.test(path)) return reply(req, 400, { error: "Unknown request" });
      const h: Record<string, string> = { ...svc };
      if (typeof b.range === "string" && /^\d+-\d+$/.test(b.range)) { h.Range = b.range; h.Prefer = "count=none"; }
      const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: h });
      const text = await r.text(); if (!/^(sync_state|settings)\b/.test(view)) log("read", view, { path: path.slice(0, 200) }, r.ok);
      return reply(req, r.status === 206 ? 200 : r.status, text);
    }

    if (op === "snap") {
      const name = String(b.name ?? "");
      if (!SNAPS.has(name)) return reply(req, 400, { error: "Unknown request" });
      const r = await fetch(`${SB_URL}/storage/v1/object/dashboard/${name}.json`, { headers: svc });
      if (!r.ok) { await r.body?.cancel(); return reply(req, 404, { error: "No snapshot" }); }
      const text = await r.text(); if (name !== "sync") log("load", name, null);
      return reply(req, 200, text);
    }

    if (op === "ask") {
      const r = await fetch(`${SB_URL}/functions/v1/ask-sales`, { method: "POST", headers: { ...svc, "Content-Type": "application/json" }, body: JSON.stringify(b.payload ?? {}) });
      const text = await r.text(); log("ask", null, { question: (b.payload as Record<string, unknown>)?.question ?? (b.payload as Record<string, unknown>)?.q ?? null }, r.ok);
      return reply(req, r.status, text);
    }
    return reply(req, 400, { error: "Unknown request" });
  } catch (e) {
    return reply(req, 502, { error: String((e as Error).message) });
  }
});
