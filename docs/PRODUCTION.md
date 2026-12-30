# Production deployment

A step-by-step runbook for pointing wpxmcp at a **real, live WordPress site**. It ties together the detailed references — [WordPress auth](WORDPRESS_AUTH.md), [Configuration](CONFIGURATION.md), [the companion plugin](COMPANION_PLUGIN.md), [Cloudflare deploy](DEPLOY_CLOUDFLARE.md) and [Security](../SECURITY.md) — into one ordered sequence, and ends with a go-live checklist.

Do the WordPress-side setup (steps 1–2) once. Then follow **one** of the three deployment paths in step 3. Steps 4–5 apply to every path.

---

## 1. Prepare the WordPress site

1. **Confirm HTTPS.** wpxmcp refuses to send credentials over plain `http://` to a public host, and WordPress itself disables Application Passwords over HTTP unless the environment type is `local`. A valid TLS certificate on the production domain is a hard requirement. ([Why](WORDPRESS_AUTH.md#the-https-requirement).)

2. **Create a dedicated user and an Application Password.**
   - Make a user whose role matches what you will actually do: **Editor** for content, media and taxonomy work; **Administrator** (`manage_options`) only if you need settings, plugins, themes, WP-CLI, SQL or the companion plugin. On multisite, administrative routes require a **network super admin**. Prefer the least privilege that does the job. ([Choosing the role](WORDPRESS_AUTH.md#choosing-the-right-user-and-role).)
   - As that user: **Users → Profile → Application Passwords**, name it `wpxmcp`, and copy the generated value **with its spaces**. It is shown once. It is revocable on its own, so removing this integration never disturbs the account password. ([Creating one](WORDPRESS_AUTH.md#creating-one).)

3. **Make sure the `Authorization` header reaches PHP.** Some Apache and Nginx setups strip it, producing a `401` with entirely correct credentials — the single most common failure. Add the one-line passthrough for your server **before** testing. ([The fix](WORDPRESS_AUTH.md#the-single-most-common-failure-a-stripped-authorization-header).)

4. **If pretty permalinks are off** (Settings → Permalinks = Plain), set `restPrefix` / `WORDPRESS_REST_PREFIX` to `/?rest_route=`. ([Detail](CONFIGURATION.md#sites-without-pretty-permalinks).)

---

## 2. Install the companion plugin (optional, but needed for some tools)

Content, media, taxonomies, users, comments, plugins, menus, widgets, block templates, SEO metadata, link checks and the fleet report **all work through core REST without the plugin**. Install it only if you need the tools marked 🔌 in the [tool reference](TOOLS.md): emulated WP-CLI, guarded SQL, theme drafts, error logs, profiling, plugin settings and admin screens, unregistered meta, options and snippets.

To install on a live site:

1. Download **`wpxmcp-helper-<version>.zip`** from the [latest release](https://github.com/alokemajumder/wpxmcp/releases/latest) (it is attached to every release; its version matches the server you are deploying).
2. **wp-admin → Plugins → Add New → Upload Plugin**, choose the zip, install, activate.
3. The plugin version shown in wp-admin must match the server version. If it does not, you are running an older plugin — upload the matching zip.

Build the zip yourself instead, if you prefer, with `npm run plugin:zip` (output in `build/`).

**Production hardening switches** (in `wp-config.php`), all optional and all fail-closed:

| Constant | Effect |
| --- | --- |
| *(default — nothing set)* | SQL is **read-only**; every route needs an authenticated administrator. |
| `define( 'WPXMCP_ALLOW_SQL_WRITES', true );` | Required before any mutating SQL runs. Leave it **unset** unless you deliberately want write SQL. |
| `define( 'DISALLOW_FILE_EDIT', true );` | Blocks theme-file edits **and** stops stored PHP snippets from running. |
| `define( 'DISALLOW_FILE_MODS', true );` | Also blocks plugin/theme installs, updates and activations via WP-CLI. |
| `define( 'WPXMCP_KEEP_DATA', true );` | Keeps the plugin's options and drafts if the plugin is later deleted (default removes them). |

See [the companion-plugin doc](COMPANION_PLUGIN.md) for exactly what each endpoint touches and how it is guarded.

---

## 3. Choose a deployment path

### Path A — Cloudflare Worker (remote, recommended for teams and multi-site)

Credentials live in Cloudflare's secret store, not on each operator's machine, and every client authenticates to your Worker with a shared bearer token. Full steps, including the one-click deploy button, custom domains and rotation, are in **[Deploy to Cloudflare](DEPLOY_CLOUDFLARE.md)**. In short:

1. `npx wrangler deploy` (or the one-click button).
2. Set secrets:
   - `WPX_AUTH_TOKEN` — a long random bearer token clients must present. **Generate with `openssl rand -hex 32`** (≥ 32 chars, or the Worker refuses every request with `503`).
   - `WPX_SITES` — the JSON site array (see step 2 of the Cloudflare doc).
   - `WPX_ALLOWED_ORIGINS` — set only for browser clients (e.g. `https://claude.ai`); leave unset otherwise.
3. Connect a client with the Worker URL and `Authorization: Bearer <token>`.

> `WPX_SITES_FILE` and `WPX_UPLOAD_ROOTS` do **not** apply on Workers (no filesystem). `create_media` from a local path is a local-only feature.

### Path B — Desktop extension (`.mcpb`, single site)

For a single operator on Claude Desktop (or another `.mcpb`-capable client):

1. Download **`wpxmcp-<version>.mcpb`** from the [latest release](https://github.com/alokemajumder/wpxmcp/releases/latest).
2. Install it in the client and fill the three config fields: **WordPress site URL**, **username**, **Application Password**.

The client stores the credential in its own secret store. This path manages one site.

### Path C — Local stdio (single or multi-site)

For Claude Code and other JSON-configured clients running the server locally. The shortest route is the PyPI package, which needs only Node 22 or newer on `PATH`: use `uvx wpxmcp` as the command, with the same environment variables as below (`uvx wpxmcp --doctor` checks the setup). Or clone and build (the package is not on npm — you run the built `dist/index.js`):

```bash
git clone https://github.com/alokemajumder/wpxmcp.git
cd wpxmcp && npm install && npm run build     # Node 22 or newer
```

Then register it. For a single site:

```bash
claude mcp add wpxmcp -- node /absolute/path/to/wpxmcp/dist/index.js \
  -e WORDPRESS_URL=https://example.com \
  -e WORDPRESS_USERNAME=admin \
  -e "WORDPRESS_APP_PASSWORD=abcd EFGH ijkl MNOP qrst UVWX"
```

Or via JSON config, pointing a `WPX_SITES_FILE` at a multi-site list:

```jsonc
{
  "mcpServers": {
    "wpxmcp": {
      "command": "node",
      "args": ["/absolute/path/to/wpxmcp/dist/index.js"],
      "env": {
        "WPX_SITES_FILE": "/absolute/path/to/sites.json"
      }
    }
  }
}
```

- Use `WPX_SITES_FILE` (a JSON file, mode `600`) or `WPX_SITES` (inline JSON) for several sites; or the `WORDPRESS_URL` / `WORDPRESS_USERNAME` / `WORDPRESS_APP_PASSWORD` triple for one. Full precedence and every option is in [Configuration](CONFIGURATION.md).
- **`WPX_UPLOAD_ROOTS`** — if you use `create_media` with a local `file_path`, set this to the directories it may read from (colon-separated). Unset, it can read any non-hidden media file; set it in production to confine that.
- Node.js 22+ is required.

---

## 4. Verify before going live

Run the doctor against the production config (it makes read-only calls only):

```bash
npm run doctor            # local/stdio
# or, from inside any client:
# call test_site
```

It reports the config source, each site's reachability, whether credentials authenticate, the role's capabilities, and whether the companion plugin is present and at which version. A green `test_site` is the gate for going live.

For the Worker, confirm it is reachable and rejects an unauthenticated request (expect `401`/`403`), then succeeds with the bearer token.

---

## 5. Operate safely

- **Start read-only.** Set `"writable": false` on a production site while you learn it; every write is refused at the server before any request is made, while read-only SQL, read-only WP-CLI, profiling and viewing admin screens keep working. Flip it to `true` only when ready. ([Read-only production](CONFIGURATION.md#read-only-production).)
- **Expose only what the deployment needs.** `WPX_TOOLS=content,taxonomy,media` (for example) hides every other tool group, which shrinks both what a model can do and the tool list every session pays for. ([Exposing fewer tools](CONFIGURATION.md#exposing-fewer-tools).)
- **Confirmations hold.** Bulk edits, SQL, search-replace, plugin-settings writes and admin-form submissions preview first and require a single-use confirm token; permanent deletes and administrator grants require an explicit `confirm`. These are server-enforced and cannot be configured away.
- **Rotate and revoke** the Application Password and the Worker token on a schedule and whenever an operator leaves. ([Rotating](WORDPRESS_AUTH.md#revoking-and-rotating), [Worker rotation](DEPLOY_CLOUDFLARE.md#rotating-and-revoking).)
- **Audit trail.** Locally, actions are logged under `WPX_HOME` (`~/.wpxmcp`); set `WPX_AUDIT=off` to disable. On Workers, bind a KV namespace via `WPX_AUDIT` for a durable trail. ([Durable audit trail](DEPLOY_CLOUDFLARE.md#8-durable-audit-trail-optional).)
- **Keep a current backup** before running anything destructive (write SQL, search-replace, bulk deletes, plugin/theme changes). wpxmcp does not take backups for you.

---

## Go-live checklist

- [ ] Production domain serves valid HTTPS.
- [ ] Dedicated WordPress user created with the **least** role the work needs.
- [ ] Application Password generated and stored in the client's / Cloudflare's secret store — never committed to the repo.
- [ ] `Authorization` header passthrough confirmed (no spurious `401`).
- [ ] Companion plugin installed and **version matches the server**, if any 🔌 tools are needed — otherwise intentionally skipped.
- [ ] `wp-config.php` hardening reviewed: `WPXMCP_ALLOW_SQL_WRITES` left unset unless write SQL is wanted; `DISALLOW_FILE_EDIT` / `DISALLOW_FILE_MODS` set if file changes should be blocked.
- [ ] Worker only: `WPX_AUTH_TOKEN` ≥ 32 random chars; unauthenticated requests rejected; `WPX_ALLOWED_ORIGINS` set only if a browser client needs it.
- [ ] `WPX_UPLOAD_ROOTS` set if local-path media upload is used (local paths only).
- [ ] `npm run doctor` / `test_site` is green against the production config.
- [ ] Site left `"writable": false` until deliberately opened for writes.
- [ ] Backup and rotation procedure agreed.
