# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.4] — 2026-12-30

An end-to-end audit: security and correctness fixes in the server and the companion plugin, a smaller tool list, and corrected descriptions and playbooks. The companion plugin changed, so update it together with the server.

### Added

- **A PyPI package.** `uvx wpxmcp` (or `pipx run wpxmcp`) runs the stdio server with nothing to clone: the server and its dependencies bundled into one file behind a small Python launcher. Node.js 22 or newer is still required. Built by `npm run pypi:build` and published by the `Publish to PyPI` workflow with Trusted Publishing.

### Security

- **`profile_url` with `as_logged_in` could be turned into an authenticated write.** The profiling token was bound to a path and query but not to "a page": pointed at a REST route with `_method=POST`, it ran as the administrator with no nonce, on a read-only site, with no confirmation. `as_logged_in` now only profiles front-end pages; REST routes, wp-admin, PHP entry points and URLs carrying `rest_route`, `_method`, `action` or a nonce are refused by both the server and the plugin.
- **The SQL guard missed executable comments under `NO_BACKSLASH_ESCAPES`.** `select '\' /*! , load_file(…) */ -- '` was inspected as a string under one escape mode and executed as code under the other. A comment now counts if either reading finds one. Optimizer hints (`/*+ MAX_EXECUTION_TIME(0) */`), which could lift the statement time limit, are refused by the plugin.
- **A confirm token could be spent more than once in parallel** when the shared KV store was bound, because the check and the mark were separated by an await.
- **Admin-token screen rules could be sidestepped** with `./plugins.php`, `plugins.php/x.php`, `Plugins.php` or a percent-encoded `page=`. Paths are canonicalised and the query is matched as PHP decodes it. Core `admin-ajax.php` actions that install, update, delete or edit plugin and theme code, or add users, are refused on token requests.
- **The plugin's own transients were writable as options** (`_transient_wpxmcp_sr_*`, `_transient_wpxmcp_admin_tok_*`), which could forge a search-replace dry run or an admin token. They are protected, and salts stored in the database are no longer readable through the option tools.
- **`rest_api` let a plugin batch delete through unconfirmed** (`POST /wc/v3/products/batch {"delete":[…]}`).
- Admin and profiling tokens are consumed atomically; changing an active snippet's `location` deactivates it for re-review; SSRF checks cover IPv4-compatible, NAT64 and 6to4 IPv6 forms.

### Fixed

- **Base64 uploads over 4 MiB were refused on the Worker.** The SDK's default body cap applied after the server's own 32 MB one.
- **Read tools failed on `writable: false` sites.** A read-only SQL query, a read-only WP-CLI command, `profile_url`, `get_template_for_url` and `admin_page` all POST to the plugin and were refused as writes. They now work on a read-only site; every actual write is still refused.
- **`find_content_by_url` could resolve to the wrong item.** For `/company/about-us/`, a post with the slug `about-us` was accepted as a single hit and could then be edited. A published single hit must now match the requested path. A site-relative URL (`/about-us/`) no longer resolves to "site root".
- A route that answers with a JSON string is no longer reported as `invalid_json`; `site_id: ""` means the default site; a single site object in `WPX_SITES` is accepted; `stripHtml` no longer leaks script and style bodies after a character such as "İ"; durable audit entries with non-ASCII text are no longer dropped; `security_audit` no longer reads `5.2.1-free` as a pre-release of `5.2.1`; `check_links` identifies trashed targets.

### Changed

- **`tools/list` is 12% smaller** (198 KB to 174 KB): the `$schema` URL, the ±MAX_SAFE_INTEGER bounds Zod adds to every integer, the duplicated `annotations.title` and a long `site_id` description are gone. Nothing a model reads to choose or call a tool was removed.
- **The Worker builds its toolset and site registry once per isolate** instead of on every request, and the client's 60-second caches now survive between requests. Detecting the companion plugin fetches the namespace list instead of the whole REST index.
- `WPX_TOOLS` is documented (see CONFIGURATION.md). The `skills` group is now always on, and a filtered server says which groups are off.
- `discover_rest_routes` with no filter returns namespaces and route counts instead of up to 400 routes; `discover_abilities` no longer repeats every input schema. Error reports no longer repeat the code and message or dump an HTML error page.
- The Node audit log is read from its tail instead of whole.

### Documentation

- Corrected tool descriptions and playbooks that said something the code does not do: saved skills cannot shadow bundled ones, `get_page_html` does not need the plugin, theme tools default to the most recent draft, theme rollback targets the returned `backup`, administrator grants need `confirm: true`.

## [2.1.3] — 2026-12-25

A production-packaging release: the companion plugin version is aligned with the server, an installable plugin zip is produced and attached to each release, and a production deployment runbook is added. No server tool behaviour changes from 2.1.2.

### Fixed

- **The companion plugin now reports the correct version.** The 2.1.2 release shipped the plugin's security changes (SQL exec-comment refusal, the narrowed protected-option guard, settings mask write-back, the snippet run-time gate) but left the plugin header, `WPXMCP_VERSION` and `readme.txt` stable tag at 2.1.1, so a site would not recognise them as an update. Everything is now 2.1.3 in lockstep with the server.

### Added

- **An installable companion-plugin zip** (`wpxmcp-helper-<version>.zip`), built by `npm run plugin:zip` and attached to each GitHub release, so the plugin can be installed from **wp-admin → Plugins → Add New → Upload** without cloning the repository.
- **`docs/PRODUCTION.md`** — a production deployment runbook and go-live checklist covering all three install paths (Cloudflare Worker, desktop `.mcpb`, local stdio/npx), Application Password setup, the companion-plugin install, and the security hardening switches (`WPX_AUTH_TOKEN`, `WPX_UPLOAD_ROOTS`, `WPXMCP_ALLOW_SQL_WRITES`, `WPX_ALLOWED_ORIGINS`).

## [2.1.2] — 2026-12-25

An end-to-end audit pass: security hardening, correctness fixes, and corrected documentation claims.

### Added

- An **MCP Bundle** (`wpxmcp-<version>.mcpb`) built by `npm run mcpb:build` and attached to each release, installable in desktop clients without cloning or building.
- `server.json` and a `Publish to MCP Registry` workflow: on each release the bundle is built, attached, and the server is published to the official MCP Registry as `io.github.alokemajumder/wpxmcp` using GitHub OIDC (no stored token).

### Fixed

- `find_content_by_url` (and `get_content_summary`) no longer resolve an ambiguous URL to the wrong item: when several pages share a slug under different parents, or several search results end in the same slug, only an exact permalink match is accepted — otherwise the URL is reported unresolved rather than guessed. A write (`update: true`) can no longer land on the wrong page.
- `get_theme_mods`, `set_theme_mod` and `set_content_meta` are now marked as requiring the companion plugin (they always did); `docs/TOOLS.md` counts corrected to 110 stock / 40 companion.
- `bulk_update_content` with an explicit empty `ids: []` now updates nothing, instead of falling through to a site-wide match-all.
- SEO head and link extraction lower-case the markup with an ASCII-only fold, so a Turkish dotted `İ` (which expands to two code units under a locale fold) no longer shifts the offsets used to slice out tags.
- `run_wp_cli` allows a shell metacharacter inside a quoted value (a literal like `"Tea & Cake"`), while still refusing unquoted metacharacters — now including any after a `--` separator.
- `submit_admin_form` reports `submitted: false` when the POST returns an HTTP 4xx/5xx, instead of claiming success for a save that did not happen.

### Fixed — security

- **Executable, version-gated SQL comments (`/*! … */`, `/*M! … */`) are refused** by both the server's SQL inspector and the companion plugin, rather than spliced back in and re-lexed: a quote inside such a comment could desync the normalizer from MySQL's own parse. The same characters inside a string literal stay an ordinary value.
- **REST routes carrying a control character or a `#` fragment are refused**, closing a desync between the route that was policy-checked and the one sent; a `_method` override is now also caught when smuggled through a `NUL`-suffixed key, and a `/batch/v1` body is inspected whether it is a list or the object form PHP accepts (it no longer fails open).
- **Custom site headers** (Cloudflare Access tokens and the like) are withheld on an `http` hop of an `https` site in the profiler, accessibility check, admin-form fetch and internal link checker, so they are never sent in cleartext.
- **Saved skills** cannot shadow a built-in playbook or escape the skills directory (`delete_skill` validates the name like `save_skill`, and the Node platform confines the path).
- **`create_media`** no longer reads a document or archive (PDF, CSV, spreadsheet, zip…) from an arbitrary path when `WPX_UPLOAD_ROOTS` is unset; images, audio, video and fonts still upload from anywhere.
- **`stripHtml` is linear**, removing a quadratic-backtracking denial-of-service on pathological markup.
- **Creating or promoting an administrator** (`create_user`, `update_user`) previews and requires `confirm`, matching the `rest_api` path to `/wp/v2/users`.
- **Plugin settings masking is not written back:** a settings object read with `reveal: false` and sent back to change one field no longer overwrites a secret with its own `••••` mask.
- **`guard_protected_option`** no longer blanket-exempts every `wpxmcp_` option during a token-authenticated admin request — only the plugin's own bookkeeping is exempt, so a token-driven form POST cannot switch on `wpxmcp_snippets`.
- **Stored PHP snippets do not run** while `DISALLOW_FILE_EDIT` or `DISALLOW_FILE_MODS` is set, closing the execution path for any that predate the constant.
- **CI:** the publish workflow builds the exact release tag (not the default branch) on a manual re-publish, and the OIDC publish step is split into its own job that runs no dependency code.

### Documentation

- Corrected overstated safety claims in `README.md`, `SECURITY.md` and `mcpb/manifest.json`: confirm tokens gate bulk edits, SQL, search-replace, plugin-settings writes and admin-form submissions (not "every destructive path"); permanent deletes need an explicit `confirm`; off-site/private-network fetch refusals and confirm tokens are server-side, while the plugin re-enforces the SQL, protected-option and path guards.
- `COMPANION_PLUGIN.md`: update by replacing the plugin in place, not by deleting first (deleting runs `uninstall.php` and erases snippets, field groups, the audit log and theme drafts).
- Noted that the server is MIT while the companion plugin is GPL-2.0-or-later; that `save_skill` is local-server only; and that `fleet_report` update/PHP/Site-Health fields and Yoast / The SEO Framework writes need the companion plugin.

## [2.1.1] — 2026-12-25

The findings 2.1.0 documented rather than fixed.

### Changed

- **The WP-CLI emulation refuses what it does not implement.** An extra argument or an unsupported flag is an error, never ignored — `search-replace old new wp_posts` used to rewrite every table. `--format=json` on `option update`, `post meta update`, `user meta update` and `theme mod set` stores the decoded value, as in WP-CLI. A value containing spaces must be quoted.
- **`save_skill` needs `overwrite: true`** to replace a saved skill or shadow a bundled playbook, since a saved skill is loaded by every later session.
- `update_template` no longer requires `content`; a title or description can be changed alone.

### Fixed — security

- **DNS rebinding is closed on Node.** `create_media` by URL and `check_links` connect through a resolver that refuses private answers, so the address that is checked is the address that is connected to.
- `admin_page` treats `nonce`, `pwd`, `credential` and bare `*_key` field names as sensitive and omits their values.

### Fixed

- A route missing from an older companion plugin now says "update the plugin" on every plugin-backed tool, rather than suggesting `discover_content_types`.
- `list_menus` and `list_reusable_blocks` return everything instead of the first 100.
- `validate_theme_json` knows every CSS named colour and the system colours; resolves preset variables the way WordPress names them (`accent2` → `--wp--preset--color--accent-2`), so contrast failures on such slugs are reported; accepts protocol-relative font URLs; and no longer rounds 4.4999 up to a pass.
- `check_accessibility` checks text-highlight colours instead of reading the slug as "inline".
- SEO checks ignore a commented-out `<title>` and combine multiple robots metas; link checks skip links inside `<script>`, `<style>`, `<textarea>` and `<template>`.
- `security_audit` orders pre-release versions correctly (`beta10` after `beta2`).
- `update_plugin_settings` rejects `value: null` before issuing a token; `delete_field_group` validates the key; stock-photo searches time out after 20 seconds; a scaffolded design token with an unbalanced `(` no longer swallows the declarations after it.

## [2.1.0] — 2026-12-25

A production-hardening release, audited end to end against **WordPress 7.2** (PHP 7.4–8.6) — the core source, the 7.2 field guide and a live install. Three independent reviews (server core, tools, companion plugin) and a new live suite that attacks every guard from both sides. **Update the companion plugin together with the server.**

### Breaking and changed

- **Node 22 or newer** is required (`engines.node`). CI runs Node 22, 24 and 26 and PHP 7.4, 8.3 and 8.6.
- **Credentials are not sent over plain `http://` to a public host.** A site with a username, token or custom headers must use `https://`, be on a local or private address, or set `"allowInsecureHttp": true` (`WORDPRESS_ALLOW_INSECURE_HTTP`, `WP_SITE_<ID>_ALLOW_INSECURE_HTTP`). The server refuses to start otherwise.
- **The Worker's `WPX_AUTH_TOKEN` must be at least 32 characters**; a shorter one answers `503`. Only the `Bearer` scheme is accepted.
- **`rest_api` confirms what the dedicated tools confirm.** Every `DELETE`, and every write to `/wp/v2/users`, `plugins`, `themes`, `settings` and application passwords, returns a preview and a `confirm_token` first. Writes to the companion plugin's own routes are refused — use the dedicated tool — including when wrapped in `/batch/v1`.
- **`run_wp_cli` confirms commands that delete, overwrite or grant**: `option update`, `option delete`, `plugin delete`, `post meta delete`, `theme activate`, `user meta update`, `user add-role`, `user remove-role` (and `search-replace`, as before).
- **`delete_menu_item`, and `delete_widget` with `force`, need `confirm: true`**, like every other delete without a trash.
- **`bulk_update_content` refuses more ids than `limit`** instead of dropping the rest silently.
- **Tools are annotated destructive unless marked otherwise.** `destructiveHint` now defaults to `true` for every non-read-only tool; create/install/add tools are explicitly additive.
- **`create_media` with `file_path` reads only media.** Dot-files and dot-directories, files inside `WPX_HOME`, files with no extension, `.json`, `.xml`, keys and devices are refused; symlinks are judged by their target; `WPX_UPLOAD_ROOTS` optionally restricts reads to listed directories.
- Companion plugin: **creating a snippet or changing its code requires `edit_plugins`**, so `DISALLOW_FILE_EDIT` switches it off. Admin-token requests cannot activate snippets.
- Companion plugin: **draft preview links last one hour** (was six) and are stored only as a keyed hash.
- Companion plugin: the text domain is `wpxmcp-helper`, matching the plugin slug.

### Fixed — security

- A `_method` override hidden behind PHP's parameter-name mangling (`.method`, ` _method`, `_method[`) is recognised everywhere, including on read-only sites.
- Routes that climb out of the REST API (`..`, encoded dot segments, backslashes) and a caller-supplied `rest_route` are refused.
- Responses are read through a 32 MiB cap; the Worker's body cap now holds without a `Content-Length`.
- Network errors no longer echo header values.
- `get_page_html`, `security_audit`, `seo_site_check`, `check_links`, `check_accessibility` and `validate_theme_json` no longer use regular expressions that a hostile page could make run for seconds or minutes; pages are scanned in linear time, and deeply nested markup can no longer overflow the stack.
- Custom site headers (Cloudflare Access tokens and the like) are not sent on a plain-http hop of an https site.
- Companion plugin SQL: `SLEEP`, `BENCHMARK`, `GET_LOCK` and similar are refused; file-access and stacked-statement checks hold under both backslash-escape readings; a `LIMIT` inside a subquery no longer switches the row cap off; a statement timeout applies; `user_pass` and `user_activation_key` are redacted; read-only mode fails closed.
- Companion plugin WP-CLI: `user meta` cannot read session tokens or application passwords or write capabilities; role changes need `promote_user` and cannot demote yourself or the last administrator; `search-replace` unserialises without instantiating classes and skips protected options; a failed plugin or theme install is reported as a failure.
- Companion plugin admin tokens: the forbidden-screen list is enforced in the plugin as well as the server (plugins, themes, users, import/export, updates, the snippet screen); tokens work only under `/wp-admin/`; protected options cannot be changed through a token-authenticated settings save.
- Protected options: names that are empty or contain non-ASCII characters (which MySQL's collation could fold onto a protected name) are refused; `initial_db_version`, `db_upgraded`, `uninstall_plugins` and `recently_activated` are protected; settings backups and preview tokens are not readable through `get_option`.
- The profiler token requires a super admin on multisite and works on `GET`/`HEAD` only.

### Fixed

- **`publish_draft_theme` publishes in place** when the draft was cloned from the active theme: the live directory keeps its name, so menus, widgets, theme mods and Site Editor customisations stay attached. Theme files are written atomically and opcache is invalidated. Only the three newest backups are kept.
- **`submit_admin_form` re-posts what a browser would**: multi-line textareas keep their line breaks, unchecking a checkbox posts its hidden fallback rather than `false`, every selected option of a multi-select is sent, disabled and reset controls are not, and the primary submit button is.
- Pages containing `İ` no longer shift parsed offsets (lost form fields, swallowed markup).
- `get_page_html` reads `<meta>` tags whatever the attribute order or quoting, and counts `alt=""` as decorative rather than missing (`audit_content` too).
- `code_snippet` update no longer moves a snippet to "everywhere", and reports that changed code is disabled until reviewed.
- `purge_cache` for one URL works when the configured host differs from the site's `home`, and on subdirectory installs.
- `security_audit` no longer treats `10.example.com` as a local site; a scaffolded theme named `wp` no longer redeclares core functions.
- A crash in a tool is logged to stderr instead of ending the stdio server silently.

### Added

- `audit/run5.mjs` — a live hardening suite: each guard is attacked through the tool and then against the plugin directly. `npm run audit` now runs five suites.
- `uninstall.php` — deleting the plugin removes its options, transients, user meta and draft/backup theme directories (define `WPXMCP_KEEP_DATA` to keep them).
- A durable Worker audit trail: with a `WPX_AUDIT` KV binding, entries are written per key and read back by `get_audit_log`.
- `npm audit --omit=dev --audit-level=high` in CI; GitHub Actions pinned by commit.

### Dependencies

- `@modelcontextprotocol/server` and `/client` 2.6, `undici` 7.30.5, `zod` 4.6, wrangler 4.177 — `npm audit` reports 0 vulnerabilities (was 11).

### Verified on WordPress 7.2

- Six core abilities (three new in 7.2) are discovered and run; the comments `status` parameter (now an array) accepts every form the tools send; revision `meta` as `[]` is handled; `NO_BACKSLASH_ESCAPES` being disabled by core matches the SQL lexer's default reading. Scaffolded themes and the plugin declare `Tested up to: 7.2`.

## [2.0.0] — 2026-09-15

A protocol migration, 33 new tools, 11 new playbooks, and a line-by-line audit of the server and the companion plugin. **Update the companion plugin together with the server**: the new plugin-backed tools call routes a 1.0.0 plugin does not have, and say so when they meet one.

### Breaking and changed

**Protocol and SDK**
- Moved from `@modelcontextprotocol/sdk` v1 to `@modelcontextprotocol/server` v2, and from zod 3 to zod 4.
- Serves **MCP 2026-07-28** — stateless, no `initialize` handshake, `server/discover`, a per-request `_meta` envelope — **and** 2025-era clients (`2025-11-25`, `2025-06-18`, `2025-03-26`) from the same endpoint, over both stdio (`serveStdio`) and HTTP (`createMcpHandler`). The hand-written stateless HTTP transport is gone.
- Both entry points now build the server through one `createWpxServer` (`src/lib/server.ts`). `tools/list` carries a one-hour private cache hint for 2026-07-28 clients.
- Raw HTTP requests must send `Accept: application/json, text/event-stream`; without it the server answers `406`. Requests over 32 MiB (by `Content-Length`) are refused with `413`.
- The Worker's CORS headers now allow `Accept`, `Mcp-Method` and `Mcp-Name` and expose `WWW-Authenticate`, and are sent on `401`/`503` refusals too. `/health` reports the supported `protocol` revisions.

**Removed**
- `WPX_ALLOW_EVAL` and the `eval` entry on the WP-CLI allowlist. The plugin never implemented `eval`; neither did it implement `site list`, `user create`, `user update` or `language core list`, which are also gone from the allowlist rather than failing after the fact.

**Stricter by default**
- `get_page_html` fetches only pages on the configured site; other hosts, and redirects to them, are refused. Bodies are capped at 5 MB.
- `create_media` with `url` refuses private, loopback, link-local and local-network addresses, including after redirects and (on Node) after DNS resolution. The WordPress site's own host is always allowed; `WPX_ALLOW_PRIVATE_URLS=true` lifts the rest.
- The REST client no longer follows a redirect to another origin, or one that would turn a write into a GET; it stops and says which URL to configure instead.
- Site configuration is validated when it loads: `writable` and `allowInsecureTLS` must be real booleans (so `"writable": "false"` can no longer leave a site writable), `timeoutMs` must be positive, and a pasted `/wp-json` on `url` is stripped.
- `rest_api` treats a `_method` override as the method WordPress will dispatch, so `GET ?_method=DELETE` needs a writable site and is audited.
- `set_option` refuses role tables, salts, `default_role`, core bookkeeping options (`cron`, `db_version`, `rewrite_rules`, upload paths and others) and anything prefixed `wpxmcp_`.
- Companion plugin: on multisite every route requires a network super admin; theme-file writes, drafts, scaffolds and publishes require `edit_themes`, so `DISALLOW_FILE_EDIT` and `DISALLOW_FILE_MODS` are honoured; plugin and theme installs, updates, activations and deletions through WP-CLI check the matching capability.
- Companion plugin: `search-replace` refuses a real run unless the same user dry-ran the same replacement in the last ten minutes, enforced site-side.
- Companion plugin: `/themes/publish` publishes only wpxmcp drafts, and refuses a theme with a broken header or a missing parent before touching anything.
- Companion plugin: changing the code of an **active** snippet deactivates it until it is re-approved in wp-admin.
- Companion plugin: `cron event run` runs only events that are actually scheduled, with their scheduled arguments, instead of firing an arbitrary action with none.
- `list_media` no longer offers the `file` media type (WordPress rejects it); `bulk_update_content` no longer offers `future` as a status to set.

**Documentation**
- `docs/TOOLS.md` is generated from the built toolset (`npm run docs:tools`) and checked for staleness in CI.

### Added

**Operations and security** (`src/tools/ops.ts`)
- `tail_error_log` — the end of the PHP error log, duplicate entries grouped and attributed to the plugin, theme or core file, with `WP_DEBUG*` state and the last fatal error the plugin recorded even when logging is off.
- `purge_cache` — purges through each cache layer's own API (WP Rocket, LiteSpeed, W3 Total Cache, WP Super Cache, WP Fastest Cache, SiteGround, Cache Enabler, Breeze, Hummingbird, Nginx Helper, Autoptimize, Proxy Cache Purge, WP-Optimize, the Cloudflare plugin, Kinsta, WP Engine, Pantheon, GoDaddy, and page-builder CSS caches), then re-fetches the page and reports its cache headers.
- `security_audit` — a 0–100 score with prioritised findings: anonymous outside-in probes (user enumeration, XML-RPC, public `debug.log`, exposed `wp-config` backups, `.git`, `.env`, directory listing, headers, version leaks, HTTPS), configuration checks through the plugin, and core/plugin/theme versions against the WPVulnerability database.
- `backup_status` — which backup plugin is in use and how old the last completed backup is.

**Performance profiling** (`src/tools/profiler.ts`)
- `profile_url` — Query Monitor over MCP for one front-end URL: template, every query with caller and component, duplicates, outbound HTTP calls, PHP warnings, assets, hooks, conditionals, memory and timing, as a visitor or as the administrator.
- `get_template_for_url` — which template file or block template renders a URL, and the hierarchy WordPress tried.

**Developer introspection** (`src/tools/devtools.ts`)
- `inspect_registry` — post types, taxonomies, meta, blocks, shortcodes, REST routes, hooks (with each callback's `file:line`), cron, image sizes, menus, sidebars, capabilities, scripts and styles, attributed to the plugin, theme or core file that registered them.
- `inspect_options` and `cleanup_options` — autoload weight against Site Health's 800 KB threshold, per-owner rollups and transient hygiene; cleanup previews and needs a `confirm_token`, and refuses core and protected options.
- `inspect_database` — tables with engine, collation, size, overhead and owning plugin, orphaned rows, revisions, auto-drafts, spam and non-utf8mb4 tables.

**Theme development** (`src/tools/themedev.ts`)
- `diff_global_styles`, `reset_template_customization`, `list_style_variations`, `apply_style_variation`, `list_block_patterns`, `validate_theme_json` (including WCAG contrast across style variations) and `check_accessibility`.

**SEO, content and fleet** (`src/tools/growth.ts`)
- `get_seo_meta` and `set_seo_meta` across Yoast, Rank Math, AIOSEO, SEOPress and The SEO Framework, comparing stored values with what the page renders; writes preview and need a `confirm_token`.
- `seo_site_check`, `check_links`, `internal_link_report`, `content_inventory` (with CSV), `content_calendar` and `fleet_report`.

**Operating installed plugins** (`src/tools/plugin-control.ts`)
- `inspect_plugin`, `list_admin_pages`, `admin_page`, `get_plugin_settings`, `update_plugin_settings`, `restore_plugin_settings` and `submit_admin_form` — read and change any plugin's settings and wp-admin screens as the administrator, with previews, confirmation tokens, secret redaction and backups of every overwritten value. `submit_admin_form` refuses a form that would blank settings: it checks the option group `options.php` enforces and how many of the form's controls were parsed (`force_incomplete_form` overrides).

**Themes**
- `search_themes` — search the WordPress.org theme directory.

**More from existing tools**
- `site_info` runs core's REST-exposed Site Health tests (loopback, HTTPS, background updates, page cache, Authorization header) without the plugin.
- `list_content` gains `include`, `exclude` and `sticky`, and sends `fields` as `_fields`.
- `list_comments` gains `type`; `update_comment` and `moderate_comments` gain `unspam` and `untrash`.
- `get_global_styles` gains `include_theme_defaults`; `update_global_styles` gains `merge` for a deep merge.
- `bulk_update_content` gains `remove_tags`; `audit_content` reports duplicate slugs.
- `publish_draft_theme` warns when the live theme has Site Editor customisations the draft will not carry.
- `discover_abilities` walks every page of abilities and returns their annotations.
- `delete_user` previews authored pages as well as posts, and validates `reassign_to`.
- `create_content` warns when a `future` date was not in the future and WordPress published immediately.
- `get_content` and the update tools warn when an item looks like page-builder content.

**Playbooks**
- Eleven new: `accessibility`, `content-publishing`, `fleet-maintenance`, `performance`, `plugin-settings`, `security-hardening`, `site-down`, `site-launch`, `theme-json`, `woocommerce` and `wp-developer` — 20 in all, every one restructured into the same When this applies / Rules / Procedure / Verify / Report back shape.

**Companion plugin**
- New classes for diagnostics (error log, fatal-error recorder, cache purge, security facts, backup detection), introspection (registry, options, database, options cleanup), per-request profiling, and plugin administration. The full route table is in [docs/COMPANION_PLUGIN.md](docs/COMPANION_PLUGIN.md).
- `WPXMCP_SAFE_MODE` in `wp-config.php` skips every snippet, for a snippet that takes the site down.

**Quality**
- Tests for the tool contract (every tool and parameter described, schemas convert to JSON Schema and are served by `tools/list`), playbook accuracy (every tool, parameter, literal value and WP-CLI command a playbook names must exist), playbook routing, both protocol eras over the HTTP transport, and the helpers behind every new tool module.
- The live audit suites run over both protocol eras (`WPX_AUDIT_ERA=legacy`), and measure coverage against the live `tools/list` instead of a checked-in snapshot.
- A `companion` field on tool definitions, for tools that reach the plugin indirectly.

### Fixed

**REST client and configuration**
- A redirected POST was silently re-sent as a body-less GET and reported success; custom site headers were forwarded to whatever origin a redirect named.
- JSON preceded by PHP notices (`display_errors` on) was returned as a string; it is now recovered, and JSON that cannot be parsed is reported as such.
- The request timeout now covers the response body, so a server that sends headers and stalls cannot hang a call.
- A route carrying its own query string broke on `?rest_route=` sites.
- `hasHelperPlugin` treated an unreachable site or rejected credentials as "plugin not installed", so tools told people to install a plugin they had.
- A `WPX_SITES` parse error quoted the surrounding JSON, which could include a password.
- A read-only home directory stopped the local server from starting; a truncated `confirm.key` was trusted, and two servers starting together could overwrite each other's key.

**Content, taxonomies, comments, users**
- Post types and taxonomies with a custom `rest_namespace` were addressed under `/wp/v2` and could not be read or written.
- Setting `status: "trash"` failed, because REST does not accept it as a status; it now goes through DELETE. Trashing comments the same way means `EMPTY_TRASH_DAYS = 0` no longer turns a trash into a permanent delete.
- `edits` could be applied to rendered HTML and written back, destroying block markup, when the credentials could not read raw content; they now refuse. `find_content_by_url` re-reads in edit context before editing.
- A regex edit matching several times replaced only the first match instead of failing as ambiguous; a replacement containing `$&` or `` $` `` spliced in other parts of the post.
- Edits that changed nothing discarded the other fields supplied in the same call.
- Term names stored HTML-escaped (`Q&amp;A`) did not match, so duplicates were created; a create that raced an existing term failed instead of reusing it.
- Terms for a taxonomy not attached to the type were created, then silently ignored by WordPress. Removing terms by name could create them.
- `create_content` with `status: "future"` and no date published immediately.
- `get_content_terms` dropped terms beyond the first 100.
- `delete_user` without `reassign_to` sent an empty value WordPress rejects.
- `discover_content_types` fell back to a published-only count for attachments; `get_content_by_slug` searched editor-internal types and gave up where the public listing would answer.

**Media, themes, plugins, appearance**
- `create_media` accepted an HTML page as an image, read unbounded bodies into memory, mangled non-ASCII and RFC 5987 filenames, dropped the source extension when `filename` had none, and hid the new attachment id when a follow-up step failed — so a retry uploaded a duplicate.
- `audit_media` missed `-scaled` and `-rotated` derivatives and did not say when a large site was only partly scanned.
- `delete_theme_file` sent `allow_live=false` as a query string the plugin read as true, lifting the live-theme guard on every delete.
- Theme scaffolding let a name, description or author inject theme headers or close a PHP docblock, let a design token break out of the `:root` rule, and produced invalid PHP for slugs starting with a digit.
- `read_theme_file` returned binary files as broken text; `get_theme` reported the wrong parent.
- Plugin, widget, template and theme identifiers could contain dot segments or query strings that addressed a different REST route.
- `delete_plugin` on an active plugin failed without explaining why; WordPress.org errors and timeouts surfaced as crashes.
- `add_menu_item` of type `post_type_archive` without `object` failed opaquely.

**Bulk operations and safety**
- A `bulk_update_content` confirmation stayed valid if the matched items changed after the preview; it is now bound to each item's modification time. One ambiguous item failed the whole batch.
- The SQL guard mis-read `'#fff'` as a comment and collapsed whitespace inside string literals (rewriting the data a mutation writes); now a MySQL-aware lexer handles quotes, `-- ` comments and executable `/*! */` comments, checks under both backslash-escape modes, allows `INSERT()`/`REPLACE()` string functions, flags `SLEEP`, `BENCHMARK`, `GET_LOCK` and `LOAD_FILE`, and adds `LIMIT` only when no top-level `LIMIT` exists.
- Confirmation fingerprints collided for non-ASCII arguments.
- `search-replace` dry-run detection could be fooled by `--dry-run-x`, a quoted `--dry-run`, or `--dry-run=0`.
- `load_skill` matching mishandled `-es` and `-ies` plurals; `save_skill` let a newline corrupt the front matter.

**Companion plugin**
- Meta written through `/meta` and WP-CLI lost every backslash, corrupting Elementor and other JSON documents.
- Autoload reports and queries ignored WordPress 6.6's `on`/`auto-on`/`auto` values.
- Several Site Health direct tests fataled over REST; booleans from query strings (`"false"`) were cast to true.
- SQL: trailing semicolons broke the appended `LIMIT`, row limits were applied in PHP after loading every row, and results did not say when they were truncated.
- `search-replace` destroyed corrupt serialised values, skipped rows silently past 5,000, and failed on objects of unloaded classes.
- Theme drafts copied through symlinks, left partial copies and backups behind on failure, and published with none of the live theme's theme mods; `header.php` starting with `<!DOCTYPE html>` failed the syntax check; a draft name could inject into `style.css`.
- A PHP snippet causing a fatal error (rather than an exception) was not disabled; HTML snippets were stored but never output.
- WP-CLI option, meta, theme-mod, transient, role and maintenance-mode writes were not all audited; list limits were unbounded; `maintenance-mode activate` did not warn that it also blocks REST.

### Security

- **SSRF.** `get_page_html` could be pointed at any host, and `create_media` at internal services or cloud metadata, both with the server's own network access. Page fetches now stay on the configured site with every redirect re-checked; downloads refuse private, loopback, link-local, CGNAT, multicast and reserved addresses (IPv4, IPv6 and mapped forms, obfuscated literals included), re-check every redirect hop, and on Node resolve the hostname first to close DNS rebinding.
- **Live-theme guard bypass.** `delete_theme_file` could delete from the live theme without `allow_live_theme` (see Fixed).
- **Theme path traversal.** The plugin accepted `.` and `..` as theme names, null bytes, drive letters and stream wrappers in paths, and a symlinked directory that did not exist yet; paths are now resolved through the nearest existing ancestor.
- **SQL.** Statements reading or writing server files (`INTO OUTFILE`, `INTO DUMPFILE`, `LOAD_FILE`, `LOAD DATA`) are refused in every mode, and read-only queries run inside `START TRANSACTION READ ONLY`, since `WITH … DELETE` and `EXPLAIN ANALYZE` execute despite a read-only first keyword. The plugin inspects statements with its own lexer, executable comments included.
- **Guard bypass through options.** A field group key, a settings-page save, `option update`/`option delete` or `search-replace` could write `wpxmcp_snippets` (activating PHP without wp-admin review), erase the audit log, or change role definitions, salts, `default_role` or upload paths. All write paths now share one protected-option list, and `search-replace` skips the plugin's own options.
- **Multisite privilege.** A sub-site administrator could reach network-wide SQL, plugin installs and theme files.
- **Unreviewed code.** Changing an active snippet's code ran the new code on the next request without review.
- **Code injection through scaffolding.** Theme names and tokens could inject PHP into a generated theme (see Fixed).
- **Forged confirmations.** An empty or truncated local `confirm.key` would have signed tokens anyone could forge; it is now rejected and regenerated.
- **Profiler and admin-screen access** use single-use, path-bound, two-minute tokens stored only as keyed hashes, rate-limited per user, and never cached; see [SECURITY.md](SECURITY.md).
- **Secrets in output.** Plugin settings are returned with secret-looking values redacted; error-log paths are made relative; the fatal-error recorder drops query strings; profiler reports strip query-string values and URL credentials; exposed-file evidence in `security_audit` is a short redacted excerpt.

## [1.0.0] — 2026-08-23

First release. Verified end to end against a live WordPress 7.1 install.

### Added

**Transports**
- Local stdio server for Claude Code, Claude Desktop, Cursor and any stdio MCP client.
- Remote Streamable HTTP server for Cloudflare Workers, with credentials in Worker Secrets, bearer-token auth, CORS control and a one-click deploy button.
- MCP protocol `2025-11-25`, with the SDK negotiating back to `2024-11-05`.

**Multi-site**
- `list_sites`, `get_site`, `test_site`, `get_audit_log`.
- Configuration from inline JSON, a file, per-site env triples, or single-site shorthand.
- Per-site read-only mode, custom REST prefixes, extra headers and timeouts.

**Content and taxonomy**
- Nine unified content tools covering posts, pages and any custom post type.
- Targeted find/replace edits that fail loudly on a miss and refuse ambiguous matches.
- URL resolution that detects custom post types from rewrite bases, the search index and slug sweeps.
- Eight unified taxonomy tools; terms may be given by name and are created if missing.

**Media**
- Upload from a local path, a remote URL, or base64, with the full WordPress image pipeline.
- Stock photo search via Unsplash or Pexels, with attribution.
- Alt-text auditing and unused-attachment detection.

**Design and appearance**
- Sandboxed theme drafts with private tokenised preview URLs and backed-up publishes.
- Classic PHP + Tailwind theme scaffolding with design tokens in one `theme.css`.
- Menus, widgets, sidebars, block templates, global styles and Customizer settings.

**Administration**
- Users, comments, plugins, site settings, revisions, site health and rendered page HTML.
- Emulated WP-CLI (50+ commands, default-deny allowlist, no binary required).
- Guarded SQL, the WordPress Abilities API, code snippets and editable fields with thirteen field types.
- `rest_api` and `discover_rest_routes` as escape hatches for plugin routes.

**Safety**
- Content defaults to draft; deletes go to the trash; permanent deletion is double-gated.
- Dry-run previews with single-use, argument-bound confirmation tokens.
- SELECT-only SQL with row limits, stacked-statement refusal and a `wp-config.php` opt-in for writes.
- PHP syntax checking before any theme file or snippet is written; snippets land disabled.
- Append-only audit logs, both locally and on the site.

**Companion plugin**
- `wpxmcp-helper` exposing WP-CLI emulation, SQL, theme files and drafts, unregistered meta, options, theme mods, roles, site health, snippets and editable fields.

**Playbooks**
- Eight bundled skills: site setup, Gutenberg, classic themes, page builders, SEO audit, editable fields, design and troubleshooting.
- `save_skill` for your own conventions.
