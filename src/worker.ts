/**
 * Cloudflare Workers entry point — wpxmcp as a remote MCP server.
 *
 * Site credentials live in Worker Secrets, never in the repository or in a
 * client's configuration file. Set them with `wrangler secret put`, and see
 * docs/DEPLOY_CLOUDFLARE.md for the full walkthrough.
 */
import { handleMcpRequest } from "./lib/http-transport.js";
import { setPlatform, runWithRequestScope, currentRequestScope, createMemoryAudit, type AuditEntry, type Platform } from "./lib/platform.js";
import { SiteRegistry } from "./lib/registry.js";
import { loadConfig } from "./lib/config.js";
import type { ToolContext } from "./lib/tooling.js";
import { createWpxServer } from "./lib/server.js";
import { buildToolset, VERSION } from "./toolset.js";

export interface Env {
  /** JSON array or object of site definitions. The usual way to configure several sites. */
  WPX_SITES?: string;
  /** Single-site shorthand. */
  WORDPRESS_URL?: string;
  WORDPRESS_USERNAME?: string;
  WORDPRESS_APP_PASSWORD?: string;
  WPX_DEFAULT_SITE?: string;
  /** Shared secret required in the Authorization header. Strongly recommended. */
  WPX_AUTH_TOKEN?: string;
  /** Optional comma-separated allowlist of tool groups to expose (see TOOL_GROUP_NAMES); unset = all. */
  WPX_TOOLS?: string;
  /** Comma-separated origins allowed to call this Worker from a browser. */
  WPX_ALLOWED_ORIGINS?: string;
  /** Optional stock-photo providers. */
  UNSPLASH_ACCESS_KEY?: string;
  PEXELS_API_KEY?: string;
  /** Optional KV namespace for a durable audit trail across isolates. */
  WPX_AUDIT?: KVNamespace;
  [key: string]: unknown;
}

/** Per-isolate audit ring. Workers may evict the isolate at any time, so this is best-effort. */
const memoryAudit = createMemoryAudit(500);

/** KV metadata holds 1024 bytes, enough for an audit entry, so a listing needs no further reads. */
function auditMetadata(entry: AuditEntry): AuditEntry | undefined {
  // The limit is in bytes, and a title or error message in Japanese or Hindi is
  // three bytes a character — measuring .length let those entries be rejected.
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  if (bytes(entry) <= 900) return entry;
  for (const keep of [200, 60, 0]) {
    const cut = (v: unknown) => (typeof v === "string" && v.length > keep ? `${v.slice(0, keep)}…` : v);
    const smaller = { ...entry, detail: cut(entry.detail) as string | undefined, target: cut(entry.target) as AuditEntry["target"] };
    if (bytes(smaller) <= 900) return smaller;
  }
  return undefined;
}

/**
 * The registry and toolset, built once per isolate. Building 150 tool specs and their
 * schemas per request cost several ms of the 10 ms the free plan allows, and a fresh
 * registry per request threw away the client's 60-second route/type caches, so every
 * companion-plugin call re-fetched the site's whole REST index. Keyed on the string
 * configuration, so a changed secret (which arrives as a new deployment) rebuilds it.
 */
let built: { key: string; ctx: ToolContext; tools: ReturnType<typeof buildToolset> } | undefined;
function toolContext(env: Env) {
  const strings = env as unknown as Record<string, unknown>;
  const key = JSON.stringify(Object.keys(strings).sort().map((k) => (typeof strings[k] === "string" ? [k, strings[k]] : [k])));
  if (!built || built.key !== key) {
    const ctx: ToolContext = { registry: new SiteRegistry(loadConfig(env as unknown as Record<string, string | undefined>)) };
    built = { key, ctx, tools: buildToolset(ctx) };
  }
  return built;
}

// The platform is a module global and everything on it is isolate-stable, so it is
// safe to share across the concurrent requests an isolate may serve. The one value
// that must follow the individual request — its `waitUntil` — is not stored here; it
// rides in AsyncLocalStorage (see runWithRequestScope in fetch() below), so an audit
// write extends the lifetime of the request that triggered it.
function installWorkerPlatform(env: Env): Platform {
  const runtime: Platform = {
    kind: "workers",
    env: env as unknown as Record<string, string | undefined>,

    audit(entry: AuditEntry) {
      memoryAudit.push(entry);
      // A failed audit write must never fail the tool call — but it must be
      // given the chance to finish: without waitUntil the runtime may cancel
      // the write the moment the response has been sent.
      if (env.WPX_AUDIT) {
        // Keyed by a descending timestamp so a listing returns newest first.
        const inverted = String(9_999_999_999_999 - Date.now()).padStart(13, "0");
        const key = `log:${inverted}:${Math.random().toString(36).slice(2, 8)}`;
        const write = env.WPX_AUDIT
          .put(key, JSON.stringify(entry), { expirationTtl: 60 * 60 * 24 * 90, metadata: auditMetadata(entry) })
          .catch(() => undefined);
        currentRequestScope()?.waitUntil?.(write);
      }
    },

    async readAudit(limit: number, site?: string) {
      if (!env.WPX_AUDIT) return memoryAudit.read(limit, site);
      // The durable trail, shared by every isolate. KV is eventually
      // consistent, so the newest entries may lag by a few seconds.
      const out: AuditEntry[] = [];
      let cursor: string | undefined;
      try {
        for (let page = 0; page < 5 && out.length < limit; page++) {
          const listing = await env.WPX_AUDIT.list<AuditEntry>({ prefix: "log:", limit: 1000, cursor });
          for (const key of listing.keys) {
            const entry = key.metadata;
            if (entry && (!site || entry.site === site)) out.push(entry);
            if (out.length >= limit) break;
          }
          if (listing.list_complete) break;
          cursor = listing.cursor;
        }
      } catch {
        return memoryAudit.read(limit, site);
      }
      return out.length ? out : memoryAudit.read(limit, site);
    },

    confirmSecret() {
      // WPX_AUTH_TOKEN is a Worker Secret: identical in every isolate and across
      // redeploys, so a token issued by one isolate verifies in any other. The
      // Worker refuses to serve without it, so it is always present here.
      return `wpxmcp-confirm:${env.WPX_AUTH_TOKEN ?? ""}`;
    },

    // With the optional KV binding, a spent confirmation token is refused by every
    // isolate, not only the one that accepted it. KV is eventually consistent, so
    // this narrows the replay window rather than closing it; the signature and the
    // ten-minute expiry still apply either way.
    spentTokens: env.WPX_AUDIT
      ? {
          has: async (hash: string) => (await env.WPX_AUDIT!.get(`spent:${hash}`)) !== null,
          add: async (hash: string, expiresAt: number) => {
            const ttl = Math.max(60, Math.ceil((expiresAt - Date.now()) / 1000));
            await env.WPX_AUDIT!.put(`spent:${hash}`, "1", { expirationTtl: ttl });
          },
        }
      : undefined,

    // No readLocalFile: a remote Worker has no access to the caller's disk.
    // create_media explains this and points at `url` / `base64_data` instead.

    skills: {
      canSave: false,
      listSaved: () => [],
    },
  };

  setPlatform(runtime);
  return runtime;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin");
  const allowed = (env.WPX_ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);

  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };

  if (origin && (allowed.includes("*") || allowed.includes(origin))) {
    headers["Access-Control-Allow-Origin"] = origin;
  } else if (allowed.includes("*")) {
    headers["Access-Control-Allow-Origin"] = "*";
  }
  return headers;
}

/** The shortest shared secret this Worker will run with. `openssl rand -hex 32` gives 64. */
const MIN_AUTH_TOKEN_LENGTH = 32;

/**
 * Constant-time comparison, so a wrong token cannot be discovered by timing.
 * Both sides are hashed first: the digests are always the same length, so
 * neither the comparison time nor an early exit reveals how long the token is.
 */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const [x, y] = [new Uint8Array(da), new Uint8Array(db)];
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** `cors` rides on the refusals too, or a browser client cannot even read why it was refused. */
async function authorize(request: Request, env: Env, cors: Record<string, string>): Promise<Response | null> {
  if (!env.WPX_AUTH_TOKEN) {
    // Deployed without a token, this Worker would let anyone drive the WordPress
    // sites whose credentials it holds. Refuse rather than run wide open.
    return new Response(
      JSON.stringify({
        error: "This deployment has no WPX_AUTH_TOKEN set, so it refuses every request.",
        fix: "Generate a long random token and set it as a Worker secret: `openssl rand -hex 32 | npx wrangler secret put WPX_AUTH_TOKEN`. Then send it as `Authorization: Bearer <token>`.",
      }),
      { status: 503, headers: { "Content-Type": "application/json", ...cors } }
    );
  }

  if (env.WPX_AUTH_TOKEN.trim().length < MIN_AUTH_TOKEN_LENGTH) {
    // The token guards every site this Worker holds credentials for, and it
    // also keys the confirmation tokens. A short one is guessable.
    return new Response(
      JSON.stringify({
        error: `WPX_AUTH_TOKEN is shorter than ${MIN_AUTH_TOKEN_LENGTH} characters, so this deployment refuses every request.`,
        fix: "Replace it with a long random token: `openssl rand -hex 32 | npx wrangler secret put WPX_AUTH_TOKEN`, then update your MCP client.",
      }),
      { status: 503, headers: { "Content-Type": "application/json", ...cors } }
    );
  }

  // Only the Bearer scheme: a bare token, or one sent as Basic, is not accepted.
  const match = /^Bearer\s+(\S.*)$/i.exec(request.headers.get("Authorization") ?? "");
  const presented = match ? match[1].trim() : "";

  if (!presented || !(await safeEqual(presented, env.WPX_AUTH_TOKEN.trim()))) {
    return new Response(
      JSON.stringify({
        error: "Unauthorized.",
        detail: "Send the deployment's shared secret as `Authorization: Bearer <token>`.",
      }),
      { status: 401, headers: { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer realm="wpxmcp"', ...cors } }
    );
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    // Unauthenticated liveness probe. Reveals nothing about the configured sites.
    if (url.pathname === "/health") {
      return new Response(
        JSON.stringify({
          service: "wpxmcp",
          version: VERSION,
          runtime: "cloudflare-workers",
          transport: "streamable-http (stateless)",
          protocol: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"],
          endpoint: "/mcp",
          auth_configured: Boolean(env.WPX_AUTH_TOKEN && env.WPX_AUTH_TOKEN.trim().length >= MIN_AUTH_TOKEN_LENGTH),
        }),
        { status: 200, headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    if (url.pathname !== "/mcp" && url.pathname !== "/") {
      return new Response(
        JSON.stringify({ error: `Unknown path "${url.pathname}". The MCP endpoint is /mcp.` }),
        { status: 404, headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    const denied = await authorize(request, env, cors);
    if (denied) return denied;

    installWorkerPlatform(env);

    // Carry this request's waitUntil in AsyncLocalStorage for the duration of the
    // call, so audit writes deep inside tool handlers extend this request's lifetime.
    return runWithRequestScope({ waitUntil: ctx ? ctx.waitUntil.bind(ctx) : undefined }, () =>
      handleMcpRequest(request, {
        headers: cors,
        onerror: (error) => console.error(`wpxmcp: ${error.message}`),
        // Throws on a configuration error, which handleMcpRequest reports per request.
        createServer: () => {
          const { ctx: toolCtx, tools } = toolContext(env);
          return createWpxServer(toolCtx, tools);
        },
      })
    );
  },
};
