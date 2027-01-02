# Configuration

## Precedence

The site list is resolved from the first source that yields anything:

1. `WPX_SITES` — inline JSON
2. `WPX_SITES_FILE` — path to a JSON file
3. `~/.wpxmcp/sites.json`, then `./wpxmcp.sites.json`
4. `WP_SITE_<ID>_*` environment triples
5. `WORDPRESS_URL` / `WORDPRESS_USERNAME` / `WORDPRESS_APP_PASSWORD`

`list_sites` reports which source was used, so there is never any doubt.

---

## Site options

```jsonc
{
  "id": "main",                    // required — how tools address this site
  "name": "Main site",             // display label
  "url": "https://example.com",    // required; https:// is assumed; trailing slash, a pasted /wp-json, query and fragment are dropped

  "username": "admin",             // WordPress username
  "appPassword": "abcd EFGH ...",  // Application Password; keep the spaces
  "bearerToken": "...",            // alternative: a JWT, or a proxy-injected token
  "wooConsumerKey": "ck_...",      // optional: WooCommerce REST API key (paired with wooConsumerSecret)
  "wooConsumerSecret": "cs_...",   // optional: WooCommerce REST API secret; sent via Basic Auth header

  "restPrefix": "/wp-json",        // "/?rest_route=" for sites without pretty permalinks
  "headers": { "CF-Access-Client-Id": "..." },  // merged into every request
  "allowInsecureTLS": false,       // accept self-signed certs (staging only; ignored on Workers)
  "allowInsecureHttp": false,      // send credentials over plain http:// to a public host (see below)
  "timeoutMs": 60000,              // per-request timeout, covering the response body too
  "writable": true,                // false makes the site read-only at the server
  "helperNamespace": "wpxmcp/v1"   // companion plugin namespace
}
```

`WPX_SITES` accepts an array, `{ "sites": [...] }`, or an object map keyed by id. snake_case spellings (`app_password`, `woo_consumer_key`, `woo_consumer_secret`, `rest_prefix`, `allow_insecure_tls`, `allow_insecure_http`, `timeout_ms`, `bearer_token`, `helper_namespace`) are accepted too.

Configuration is validated when it loads, and a mistake stops the server with a message naming the site and the field:

- `writable` and `allowInsecureTLS` must be booleans. The strings `"true"`/`"false"` (and `1`/`0`, `yes`/`no`, `on`/`off`) are read as such; anything else is an error, so `"writable": "false"` can never silently leave a site writable.
- `timeoutMs` must be a positive number.
- **`http://` with credentials is refused** unless the host is local or private (`localhost`, `127.0.0.1`, `10.x`, `192.168.x`, `.test`, `.local` and similar) or the site sets `allowInsecureHttp: true`. An Application Password sent over plain HTTP can be read by anything on the path.
- `username`, `appPassword`, `bearerToken`, `wooConsumerKey`, `wooConsumerSecret`, `restPrefix`, `helperNamespace` and `headers` are type-checked; `wooConsumerKey` and `wooConsumerSecret` must be set together (or both omitted to use WordPress credentials); a secret with a trailing newline is trimmed, and one with a line break inside it is rejected without being echoed.
- Duplicate site ids, and a `WPX_DEFAULT_SITE` that names no configured site, are errors.
- A JSON parse error reports only the position, never the text around it, because that text may be a password.

---

## Environment variables

| Variable | Purpose |
| --- | --- |
| `WPX_SITES` | Inline JSON site list |
| `WPX_SITES_FILE` | Path to a JSON site list (not available on Workers, which have no filesystem) |
| `WPX_DEFAULT_SITE` | Which `site_id` is assumed when omitted. `WORDPRESS_DEFAULT_SITE` is accepted as an alias. Defaults to the first site |
| `WORDPRESS_URL` / `WORDPRESS_USERNAME` / `WORDPRESS_APP_PASSWORD` | Single-site shorthand. Optional companions: `WORDPRESS_SITE_ID`, `WORDPRESS_SITE_NAME`, `WORDPRESS_TOKEN` (bearer token), `WOO_CONSUMER_KEY`, `WOO_CONSUMER_SECRET`, `WORDPRESS_REST_PREFIX`, `WORDPRESS_ALLOW_INSECURE_TLS`, `WORDPRESS_ALLOW_INSECURE_HTTP`, `WORDPRESS_READONLY`. `WP_URL`, `WP_USERNAME`, `WP_APP_PASSWORD` and `WORDPRESS_PASSWORD` are accepted as aliases |
| `WP_SITE_<ID>_URL` / `_USERNAME` / `_APP_PASSWORD` / `_NAME` / `_TOKEN` / `_WOO_CONSUMER_KEY` / `_WOO_CONSUMER_SECRET` / `_REST_PREFIX` / `_READONLY` / `_ALLOW_INSECURE_TLS` / `_ALLOW_INSECURE_HTTP` | One site per group. `_PASSWORD` is an alias of `_APP_PASSWORD`; the last three take any boolean spelling (`true`/`false`, `1`/`0`, `yes`/`no`, `on`/`off`) and anything else is an error |
| `WPX_HOME` | Where the audit log, the confirmation-token key and saved skills live. Default `~/.wpxmcp` |
| `WPX_AUDIT` | **Local:** set to `off` to disable local audit logging. **Workers:** the name of the optional KV binding for a durable audit trail |
| `UNSPLASH_ACCESS_KEY` / `PEXELS_API_KEY` | Stock photo search |
| `WPX_ALLOW_PRIVATE_URLS` | Set to `true` to let `create_media` (downloads by `url`) and `check_links` (external links) reach private, loopback and local-network addresses. Off by default, because those fetches run with the server's own network access. The configured WordPress host is always allowed |
| `WPX_UPLOAD_ROOTS` | **Local only.** Directories `create_media` may read `file_path` from, separated by `:` (`;` on Windows). Unset, any media file outside hidden directories and `WPX_HOME` can be read |
| `WPX_TOOLS` | Comma-separated list of tool groups to expose, e.g. `content,taxonomy,media`. Unset means all 159 tools. See [Exposing fewer tools](#exposing-fewer-tools) |
| `WPX_AUTH_TOKEN` | **Workers only** — the bearer token clients must present. At least 32 characters; a shorter one is refused with `503` |
| `WPX_ALLOWED_ORIGINS` | **Workers only** — comma-separated CORS origins, or `*` |

---

## Exposing fewer tools

Every session starts by sending the model the full tool list. With all 159 tools that is about 184 KB, roughly 46,000 tokens, before the first question is asked. If a deployment only publishes content, most of that is paid for nothing.

`WPX_TOOLS` narrows the server to the groups you name:

```
WPX_TOOLS=content,taxonomy,media
```

| Group | Tools | What it covers |
| --- | --- | --- |
| `sites` | 4 | `list_sites`, `test_site` and friends. **Always on** |
| `skills` | 4 | `load_skill` and the playbook tools. **Always on** |
| `content` | 9 | Posts, pages and custom post types |
| `taxonomy` | 8 | Categories, tags, custom taxonomies |
| `media` | 7 | Media library |
| `users` | 6 | Users and roles |
| `comments` | 6 | Comment moderation |
| `plugins` | 9 | Install, activate, update plugins |
| `themes` | 16 | Theme drafts, files, preview and publish |
| `appearance` | 23 | Menus, widgets, templates, global styles, blocks |
| `site-settings` | 11 | Settings, `rest_api`, route discovery, `get_page_html` |
| `power` | 12 | SQL, WP-CLI, abilities, options, snippets, fields |
| `bulk` | 3 | Bulk update and content/media audits |
| `ops` | 4 | Error log, cache purge, backups, security audit |
| `devtools` | 4 | Registry and database inspection |
| `profiler` | 2 | `profile_url`, `get_template_for_url` |
| `themedev` | 7 | theme.json validation, accessibility, style variations |
| `growth` | 8 | SEO meta, link checks, inventory, fleet report |
| `plugin-control` | 7 | Plugin settings and wp-admin screens |
| `woo` | 9 | WooCommerce orders, products, coupons, customers and reports |

A content-only server (`content,taxonomy,media`) sends about a quarter of the full list. Names are case-insensitive; an unknown name is logged and ignored instead of stopping the server. When groups are hidden, the server instructions tell the model which ones, so it reports a missing tool instead of working around it.

On Cloudflare set it as a plain variable (`vars` in `wrangler.json`, or **Settings → Variables and Secrets**); it is not a secret.

---

## Credentials

**Application Passwords** are the supported mechanism: **Users → Profile → Application Passwords**. They are revocable individually, so removing this integration never disturbs the account's real password. Keep the spaces in the generated value.

WordPress disables Application Passwords over plain HTTP unless `WP_ENVIRONMENT_TYPE` is `local`. Use HTTPS.

**Least privilege.** `manage_options` (Administrator) is required for settings, plugins, themes, WP-CLI, SQL and the companion plugin's endpoints — on multisite the plugin requires a network super admin. Editor is enough for content, media and taxonomy work — and is the better choice if that is all you need.

---

## Authorization header passthrough

Some hosts strip the `Authorization` header before PHP sees it, which produces a 401 with credentials that are entirely correct — the single most common setup failure.

**Apache** — in `.htaccess`, above the WordPress block:

```apache
RewriteCond %{HTTP:Authorization} ^(.*)
RewriteRule .* - [E=HTTP_AUTHORIZATION:%1]
```

**Nginx + php-fpm** — inside the `location ~ \.php$` block:

```nginx
fastcgi_param HTTP_AUTHORIZATION $http_authorization;
```

`test_site` names this specifically when it detects the symptom.

---

## Sites without pretty permalinks

If `Settings → Permalinks` is set to Plain, REST is served from `?rest_route=` rather than `/wp-json/`:

```json
{ "id": "legacy", "url": "https://legacy.example.com", "restPrefix": "/?rest_route=" }
```

---

## Read-only production

```json
{ "id": "prod", "url": "https://example.com", "username": "...", "appPassword": "...", "writable": false }
```

Every write is refused at the server, before a request is made. Reads, audits and diagnostics still work — including the ones that reach the companion plugin with a POST: read-only SQL, read-only WP-CLI commands, `profile_url` and viewing wp-admin screens with `admin_page` — which makes this the right default while exploring an unfamiliar site.

---

## Requirements

Node.js 22 or newer for the local server and for building. WordPress 6.0 or newer on the sites; verified through WordPress 7.2.

---

## Verifying

```bash
npm run doctor
```

Reports the config source, each site's reachability, whether credentials authenticate, the role's capabilities, and whether the companion plugin is present. From inside a client, `test_site` does the same and returns structured checks.
