# wpxmcp
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-alokemajumder-wpxmcp-357e5e80/badge.svg)](https://www.tensorblock.co/mcp/servers/github-alokemajumder-wpxmcp-357e5e80)


**The open-source MCP server that runs your WordPress sites like a senior admin would** — content, design, plugins, SEO, performance, security and the whole fleet, from Claude, ChatGPT, Cursor or any MCP client.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/alokemajumder/wpxmcp)
[![CI](https://github.com/alokemajumder/wpxmcp/actions/workflows/ci.yml/badge.svg)](https://github.com/alokemajumder/wpxmcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![MCP 2026-07-28](https://img.shields.io/badge/MCP-2026--07--28-black.svg)](https://modelcontextprotocol.io/specification/2026-07-28)
[![WordPress 6.0–7.2](https://img.shields.io/badge/WordPress-6.0%E2%80%937.2-21759b.svg)](https://wordpress.org)
[![wpxmcp MCP server](https://glama.ai/mcp/servers/alokemajumder/wpxmcp/badges/score.svg)](https://glama.ai/mcp/servers/alokemajumder/wpxmcp)

**150 tools · 20 playbooks · stdio + remote · many sites, one server · MIT · no subscription, no usage cap**

---

## Why I built this

I run several WordPress sites, and I wanted an AI agent to do the real work on them — not just draft a post, but find out why a page is slow, fix a meta description in Rank Math, check whether a plugin update broke the checkout, tidy a bloated options table.

**The official route stopped short.** The [WordPress MCP Adapter](https://github.com/WordPress/mcp-adapter) is the right long-term idea, but it can only expose what something has registered as an *ability* — and out of the box core registers six (as of WordPress 7.2), all read-only. It is one endpoint per site, it has to be installed on every site, and nothing in it tells you why a page is slow or whether your site is exposed.

**The commercial route came with a meter.** The hosted and plugin-based MCPs that *can* do more charge per site or per seat, cap how many requests or actions you get, and hold your credentials on their servers. For a handful of sites managed every day, the limits arrived before the work was done — and I could not read, fix or extend the thing I was paying for.

So I built the server I needed, used it on my own sites until it was dependable, and released it. **It is free, MIT-licensed, self-hosted, and has no usage limit other than your own WordPress.**

---

## What it looks like

> *"The pricing page still shows the old price, and it feels slow. Sort it out."*
>
> <sub>An illustrative session, abridged.</sub>

```
find_content_by_url  https://example.com/pricing/          → page 812
update_content       edits: [{ find: "$39", replace: "$49" }]  → 1 replacement
get_page_html        /pricing/                              → still shows $39
purge_cache          scope: url                             → WP Rocket purged
get_page_html        /pricing/                              → $49 ✓
profile_url          /pricing/
  → 184 queries (61 duplicates from wp-content/plugins/pricing-table)
  → external HTTP call to api.currency.example 1.4s on every request
```

It read the **rendered page** instead of trusting a `200`, found the stale cache, and then found the real reason the page was slow — with the file and plugin responsible.

---

## How wpxmcp is different

Most WordPress MCP servers are one of three things: a thin wrapper over the REST API, a plugin that turns one site into one MCP endpoint, or a hosted service with a meter. wpxmcp is none of those. **It is a remote MCP server you own, that operates many sites the way an experienced administrator would — and proves what it did.**

### What you get here and nowhere else in one package

1. **It diagnoses, it does not just edit.** `profile_url` gives per-request queries with the plugin and `file:line` that issued them, duplicate queries, external HTTP calls and the template that rendered the page. `tail_error_log` groups fatals by the plugin responsible. `security_audit` probes from outside and checks every installed plugin against the WPVulnerability database. `inspect_options` and `inspect_database` attribute bloat to whoever left it. The other servers can change a post; they cannot tell you *why the page is slow*.
2. **It operates any installed plugin, even one with no API.** `inspect_plugin` maps what a plugin exposes; `update_plugin_settings` writes through WordPress's own settings save so the plugin's sanitiser runs — previewed, backed up, with one-call undo; `admin_page` and `submit_admin_form` read and submit real wp-admin screens as the administrator, previewed and diffed.
3. **It verifies outcomes.** Its instructions and playbooks have the agent read the *rendered* page after a change, not the status code — which is how it finds a stale cache, then purges WP Rocket, LiteSpeed, W3TC, SiteGround, Kinsta or WP Engine (`purge_cache` re-checks automatically) and looks again.
4. **Its guardrails are built to refuse, and tested.** Bulk edits, SQL, search-replace, plugin-settings writes and admin-form submissions preview first and need a single-use, argument-bound `confirm_token`; permanent deletes need an explicit `confirm`. The companion plugin independently re-enforces the SQL lexer, the WP-CLI allowlist, the protected-option list and the theme-file path limits, because its routes are reachable by anything holding the site's credentials. `rest_api` confirms every `DELETE` and every write to users, plugins, themes, settings and application passwords and refuses the plugin's own routes; `run_wp_cli` confirms commands that delete, overwrite or grant. [`audit/run5.mjs`](audit/run5.mjs) attacks these seams against a live WordPress before each release.
5. **One server, every site, your account.** One deployment on your own Cloudflare account (or `node dist/index.js` on a laptop) drives a whole fleet. Credentials sit in Worker Secrets — not on each laptop, not on a vendor's servers. `fleet_report` checks every site in one call.
6. **The site needs nothing installed for 110 of the 150 tools.** The companion plugin is optional and only adds what WordPress core has no API for at all.
7. **No meter.** The server is MIT-licensed (the companion plugin is GPL-2.0-or-later, as WordPress plugins must be); no subscription, no request quota, no telemetry.

### It is not reinventing the wheel

wpxmcp is built on what WordPress already ships: the **REST API**, **Application Passwords** and the **Abilities API** (it is a client of `wp-abilities/v1`, so plugin-registered abilities just work). When a plugin offers its own REST route or ability, wpxmcp uses it — so the plugin's validation, hooks and cache invalidation run. Its instructions direct the agent to prefer, in order: ability → REST → the plugin's own settings save → WP-CLI → guarded SQL.

### Side by side

| | Official [MCP Adapter](https://github.com/WordPress/mcp-adapter) | Stdio REST wrappers | Commercial hosted MCPs | **wpxmcp** |
| --- | --- | --- | --- | --- |
| What the agent can do | Abilities that something registered (core: six, read-only) | CRUD on posts, media, users | Broad, vendor-defined | **150 tools + every registered ability** |
| Sites per connection | One | Usually one | Many | **Many** |
| Install on each site | Required | No | Required | **Optional** |
| Remote, with central credentials | On the site itself | No — per laptop | Vendor's servers | **Your Cloudflare account** |
| Diagnostics: profiling, error log, security, database | — | — | Varies | **Yes** |
| Operate plugin settings and wp-admin screens | — | — | Varies | **Yes — settings previewed, backed up, undoable; forms previewed and diffed** |
| Preview + confirm before destruction | Up to each ability | Rarely | Varies | **Built in (server-side); plugin re-checks SQL, options, paths** |
| Cost and limits | Free | Free | Subscription, quotas | **Free, no cap** |
| Can you read and change it | Yes (GPL) | Yes | No | **Yes (MIT)** |

"—" means the project does not document the capability. Named projects, sources and the date each fact was checked are in **[docs/COMPARISON.md](docs/COMPARISON.md)**.

The official adapter is complementary, not a rival: install it if you like, and wpxmcp calls the same abilities.

### When to pick something else

- You only need plugin-registered abilities on one WordPress 7.x site → the official MCP Adapter.
- One site, one laptop, posts and pages only → any small stdio server is enough.
- You want a vendor to call and an SLA → a commercial service.

### The power of open source, in practice

- **Auditable guardrails.** Every safety claim in [SECURITY.md](SECURITY.md) is code you can read, and the live suites in [`audit/`](audit/) exercise the guards against a throwaway WordPress — checking they *refuse*, not just that they exist. (The suites are run by hand before a release; CI runs the unit tests.)
- **Extensible by you.** Add a tool with one `defineTool({...})`; save your team's conventions as a playbook with `save_skill` (on a local server — the stateless Worker cannot persist them).
- **Yours to deploy.** Cloudflare Workers free tier, or `node dist/index.js` on a laptop. No telemetry; the only outside services it calls are the ones a tool names (WordPress.org, the WPVulnerability database, stock-photo APIs you configure).

---

## What it does, by who you are

**Site owners and webmasters**
- Plain-language edits that read the page back before and after, draft before publish, and say plainly when something cannot be undone
- `security_audit` — exposed files, user enumeration, XML-RPC, weak config, admin accounts, and **known-vulnerable plugins** from the WPVulnerability database, scored and sorted
- `purge_cache` for WP Rocket, LiteSpeed, W3TC, WP Super Cache, SiteGround, Kinsta, WP Engine and more — then proves the page changed
- `backup_status` before anything risky; `tail_error_log` when the site shows a critical error

**Plugin power users — operate any installed plugin as an admin**
- `inspect_plugin` maps what a plugin exposes: REST routes, abilities, settings, admin screens
- `get_plugin_settings` / `update_plugin_settings` write through WordPress's own settings save, so the plugin's sanitisation runs — with a preview, a confirm step and one-call undo
- `admin_page` / `submit_admin_form` read and submit **any wp-admin screen** as the administrator — Yoast, Rank Math, WooCommerce, forms, caching — even where no API exists

**WordPress developers**
- `profile_url` — Query Monitor over MCP: every query with caller and plugin, duplicates, external HTTP calls, PHP warnings, assets, memory, and the template that rendered the page
- `inspect_registry` — post types, meta, blocks, REST routes, shortcodes, cron, and **hooks with `file:line`** of every callback
- `inspect_options`, `cleanup_options`, `inspect_database` — autoload bloat, orphaned data and tables, attributed to the plugin that left them
- WP-CLI (emulated — no SSH), guarded SQL, the Abilities API, `rest_api` for anything else

**Theme developers**
- Sandboxed theme drafts with private preview links; never edit a live theme
- `diff_global_styles` — what the Site Editor changed versus theme.json; `reset_template_customization` to revert
- `validate_theme_json` — schema, duplicate slugs, missing font files, **WCAG contrast** across every style variation
- `check_accessibility` on any page or draft preview; `apply_style_variation`, `list_block_patterns`, classic PHP + Tailwind scaffolding

**SEO and content teams**
- `get_seo_meta` / `set_seo_meta` across Yoast, Rank Math, AIOSEO, SEOPress and The SEO Framework — and a check that what is stored is what actually renders (Yoast and The SEO Framework writes use the companion plugin)
- `seo_site_check`, `check_links`, `internal_link_report` (orphans and link suggestions), `content_inventory` (CSV), `content_calendar`
- Page-builder aware: Elementor, Divi, Beaver Builder, Bricks and Breakdance content is detected, and an HTML edit to it returns a warning pointing at the native save path (see the page-builder playbook)

**Agencies**
- `fleet_report` — every client site in one call: reachability, WordPress version, noindex left on, HTTPS — worst first (pending updates, PHP version and Site Health need the companion plugin)
- One deployment, one bearer token per team, credentials in Worker Secrets instead of on every laptop

**[Every tool →](docs/TOOLS.md)**

---

## Guardrails that hold

- New content is a **draft**; deletes go to the **trash**, and a permanent delete needs an explicit `confirm`.
- Bulk edits, SQL, search-replace, plugin-settings writes and admin-form submissions **preview first** and return a single-use `confirm_token` bound to those exact arguments.
- The escape hatches are held to the same spirit: `rest_api` confirms every `DELETE` and every write to users, plugins, themes, settings and application passwords, and refuses writes to the companion plugin's routes; `run_wp_cli` confirms commands that delete, overwrite or grant.
- Theme work happens in a **sandboxed copy**; publishing backs up the previous theme and keeps the theme's identity, so menus, widgets and Site Editor customisations stay attached.
- Protected options, path traversal and stacked or blocking SQL are **refused twice** — in the MCP server and again in the plugin. Off-site and private-network fetches are refused at the server (host-pinned on Node; by hostname checks on Workers).
- Credentials are **never sent over plain `http://`** to a public host, and `create_media` reads only files whose type is in its media map from disk — never dot-files, keys or the server's own config (set `WPX_UPLOAD_ROOTS` to pin it to specific folders).
- A site marked `"writable": false` refuses every write but stays fully inspectable: read-only SQL, read-only WP-CLI, profiling and viewing admin screens all still work.
- `profile_url` with `as_logged_in` only ever loads a **front-end page**. REST routes, wp-admin and URLs carrying a method override, an action or a nonce are refused, so a profiling token can never become an authenticated write.
- Code snippets are created **disabled**; only a human with `edit_plugins` can switch one on, in wp-admin.
- Sensitive actions are written to an audit log: **append-only** on a local server (in memory, or KV, on Workers), and a rolling log of the last 500 companion-plugin actions on the site.

---

## Deploy remotely (recommended)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/alokemajumder/wpxmcp)

Or from the command line:

```bash
npm install
openssl rand -hex 32 | npx wrangler secret put WPX_AUTH_TOKEN
npx wrangler secret put WPX_SITES     # your sites JSON, then Ctrl-D
npm run deploy
```

Connect any client:

```jsonc
{
  "mcpServers": {
    "wpxmcp": {
      "type": "http",
      "url": "https://wpxmcp.<your-subdomain>.workers.dev/mcp",
      "headers": { "Authorization": "Bearer <your WPX_AUTH_TOKEN>" }
    }
  }
}
```

The token must be at least 32 characters; a shorter one is refused. It speaks **MCP 2026-07-28** (stateless, no handshake) and still serves clients on 2025-era revisions from the same endpoint — the same stateless, fresh-server-per-request design Cloudflare's [remote MCP guide](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/) describes. The free tier covers 100,000 requests a day. **[Full walkthrough →](docs/DEPLOY_CLOUDFLARE.md)**

## Or run it locally

```bash
git clone https://github.com/alokemajumder/wpxmcp.git
cd wpxmcp && npm install && npm run build     # Node 22 or newer
npm run doctor          # checks reachability, auth, capabilities, plugin
```

```bash
claude mcp add wpxmcp -- node /absolute/path/to/wpxmcp/dist/index.js \
  -e WORDPRESS_URL=https://example.com \
  -e WORDPRESS_USERNAME=admin \
  -e "WORDPRESS_APP_PASSWORD=abcd EFGH ijkl MNOP qrst UVWX"
```

### Or from PyPI, with nothing to clone

```bash
uvx wpxmcp --doctor        # or: pipx run wpxmcp --doctor
```

```bash
claude mcp add wpxmcp -e WORDPRESS_URL=https://example.com -e WORDPRESS_USERNAME=admin \
  -e "WORDPRESS_APP_PASSWORD=abcd EFGH ijkl MNOP qrst UVWX" -- uvx wpxmcp
```

The [PyPI package](https://pypi.org/project/wpxmcp/) is the same server bundled into one file behind a small launcher. It is still a Node.js program, so Node 22 or newer must be on your `PATH`.

Create the Application Password under **Users → Profile → Application Passwords**. WordPress only offers them over **HTTPS**, and some hosts **strip the `Authorization` header** — `test_site` detects both. **[Auth guide →](docs/WORDPRESS_AUTH.md)**

---

## Install as a desktop extension

Each release carries **`wpxmcp-<version>.mcpb`**, an MCP Bundle: the local server with its dependencies in one file. Open it in Claude Desktop (or any client that installs `.mcpb` bundles), enter your site URL, username and Application Password, and it runs — no clone, no build. Node 22 or newer must be installed. wpxmcp is also published to the official [MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.alokemajumder/wpxmcp`.

The bundle manages one site. For several sites, or a shared remote server, use the Cloudflare or local setup above.

## Try it before installing

wpxmcp is listed on **[Glama](https://glama.ai/mcp/servers/alokemajumder/wpxmcp)**, where you can browse every tool and its schema, see the server's quality score, and test it online with the MCP Inspector before deploying anything.

---

## Keep the tool list small

Every session starts by sending the model the tool list: about 174 KB, roughly 43,000 tokens, for all 150 tools. If a deployment only publishes content, set `WPX_TOOLS` to the groups it needs and pay for a fraction of that:

```
WPX_TOOLS=content,taxonomy,media
```

That example sends about a quarter of the full list. The groups, and what each holds, are in the **[configuration reference →](docs/CONFIGURATION.md#exposing-fewer-tools)**

---

## Do you need the companion plugin?

**Not for most work.** 110 of the 150 tools run against a stock WordPress with nothing installed.

The other 40 do things **core WordPress has no API for**: reading the error log, profiling a request, operating admin screens, WP-CLI, SQL, theme files, cache purges and code snippets. Each of those tools names the plugin when it is missing, and tells you how to install it. **[What it adds and how it is secured →](docs/COMPANION_PLUGIN.md)** · **[Comparison and evidence →](docs/COMPARISON.md)**

---

## Documentation

| | |
| --- | --- |
| [Production runbook](docs/PRODUCTION.md) | Go-live sequence and checklist for a real site, all install paths |
| [Tool reference](docs/TOOLS.md) | Every tool, generated from the code |
| [Deploy to Cloudflare](docs/DEPLOY_CLOUDFLARE.md) | Secrets, custom domains, rotation, troubleshooting |
| [WordPress auth](docs/WORDPRESS_AUTH.md) | Application Passwords, roles, HTTPS, header passthrough |
| [Configuration](docs/CONFIGURATION.md) | Every option and precedence rule |
| [Companion plugin](docs/COMPANION_PLUGIN.md) | What it adds, how it is secured |
| [Comparison](docs/COMPARISON.md) | Versus other WordPress MCP servers |
| [Security](SECURITY.md) | Threat model and guardrails |
| [Contributing](CONTRIBUTING.md) | Setup, conventions, adding a tool or playbook |

---

## Status

**v2.1.4.** CI on Node 22, 24 and 26, PHP 7.4, 8.3 and 8.6, with the Worker build verified on every push.

2.1.4 is a security and correctness release: its changes are covered by the unit suite (293 tests) and PHP lint on 7.4, 8.3 and 8.6; the live-WordPress run described below was last completed for 2.1.3.

Releases are verified against a **live WordPress 7.2**, not only unit-tested: the full tool surface exercised over stdio and over HTTP, on both the 2026-07-28 and 2025-era protocols, with every guardrail confirmed to refuse — through the tools and against the plugin directly. Plugin and server are checked against the WordPress 7.2 source and field guide (PHP 7.4–8.6). The suites are in [`audit/`](audit/) and re-runnable against any throwaway WordPress.

Issues and pull requests are read. Especially welcome: playbooks for plugins you know well, and adapters for more cache, backup and SEO plugins. If wpxmcp saves you time, **a star helps other people find it.**

## Development

```bash
npm install && npm run build
npm test            # unit tests, no network needed
npm run cf:dev      # the Worker locally at :8787/mcp
npm run pypi:build  # the PyPI package, into build/pypi (needs uv)
```

Adding a tool is one `defineTool({...})` — it appears on both transports and in the generated tool reference automatically.

## License

MIT — see [LICENSE](LICENSE). Not affiliated with the WordPress Foundation, Automattic, or Cloudflare.
