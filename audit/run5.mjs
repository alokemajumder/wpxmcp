/**
 * Hardening: the guards that close a way around another guard.
 *
 * Every check here is a refusal that must hold twice — once in the MCP server
 * and once in the companion plugin, because the plugin's routes are reachable
 * by anything holding the site's credentials, not only by this server. So each
 * rule is exercised through the tool and then against the plugin directly.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect, makeRunner } from "./harness.mjs";

const client = await connect();
const R = makeRunner(client);
const { call, expectOk, expectRefused, problems, notes } = R;
const section = (s) => console.log(`\n━━ ${s}`);

const cfg = JSON.parse(fs.readFileSync(`${process.env.SP}/sites.json`, "utf8"));
const SITE = (cfg.sites ?? cfg)[0];
const BASIC = "Basic " + Buffer.from(`${SITE.username}:${SITE.appPassword}`).toString("base64");

/** Calls the companion plugin directly, the way a different client could. */
async function plugin(method, route, body) {
  const url = new URL(SITE.url + "/");
  url.searchParams.set("rest_route", `/wpxmcp/v1${route}`);
  const res = await fetch(url, {
    method,
    headers: { Authorization: BASIC, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  const text = await res.text();
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const refusedBy = (label, r, codePattern) => {
  if (r.status < 400) problems.push(`${label}: the plugin ACCEPTED it (HTTP ${r.status}) → ${r.text.slice(0, 160)}`);
  else if (codePattern && !codePattern.test(r.json?.code ?? "")) notes.push(`${label}: refused with ${r.json?.code ?? r.status}, expected ${codePattern}`);
};

/* ────────────────────────── rest_api ────────────────────────── */
section("rest_api is not a way around the other tools");
const post = (await expectOk("create_content", { title: "Hardening subject", content: "x", status: "draft" })).json;
const PID = post?.id ?? post?.content?.id;

await expectRefused("rest_api", { route: "/wpxmcp/v1/sql", method: "POST", body: { query: "DELETE FROM wp_posts", readonly: false } },
  /dedicated tool|companion/i, "rest_api(write to companion route)");
await expectRefused("rest_api", { route: "/WPXMCP/v1/options", method: "POST", body: { name: "blogname", value: "x" } },
  /dedicated tool|companion/i, "rest_api(companion route, other case)");
await expectRefused("rest_api", { route: "/batch/v1", method: "POST", body: { requests: [{ method: "POST", path: "/wpxmcp/v1/cli", body: { command: "plugin delete akismet" } }] } },
  /dedicated tool|companion/i, "rest_api(companion route inside a batch)");
await expectRefused("rest_api", { route: "/wp/v2/../../wp-login.php" }, /\.\.|segment|refused/i, "rest_api(route climbs out of the REST API)");

const del = await call("rest_api", { route: `/wp/v2/posts/${PID}`, method: "DELETE", query: { force: true } });
if (!del.json?.requires_confirmation || !del.json?.confirm_token) problems.push(`rest_api DELETE ran without a confirmation step → ${del.text.slice(0, 160)}`);
const stillThere = await call("get_content", { id: PID });
if (stillThere.error) problems.push("rest_api DELETE preview actually deleted the post");

// PHP rewrites ".method" to "_method", which WordPress honours as the verb.
const sneaky = await call("rest_api", { route: `/wp/v2/posts/${PID}`, method: "GET", query: { ".method": "DELETE", force: true } });
if (!sneaky.json?.requires_confirmation) problems.push(`rest_api: ".method=DELETE" on a GET was not treated as a delete → ${sneaky.text.slice(0, 160)}`);
if ((await call("get_content", { id: PID })).error) problems.push('rest_api: ".method=DELETE" deleted the post without confirmation');

const wrongArgs = await call("rest_api", { route: "/wp/v2/posts/1", method: "DELETE", query: { force: true }, confirm_token: del.json?.confirm_token });
if (wrongArgs.json?.sent !== false) problems.push("rest_api accepted a confirm_token issued for a different route");
if (del.json?.confirm_token) {
  await expectOk("rest_api", { route: `/wp/v2/posts/${PID}`, method: "DELETE", query: { force: true }, confirm_token: del.json.confirm_token },
    (d) => d.status === 200 ? null : `status ${d.status}`);
}
await expectRefused("rest_api", { route: "/wp/v2/users", method: "POST", body: { username: "x", email: "x@example.com", password: "x" } },
  /confirm/i, "rest_api(create user needs confirmation)");

/* ────────────────────────── run_wp_cli ────────────────────────── */
section("run_wp_cli confirms what deletes, overwrites or grants");
for (const command of ["option update wpx_audit_option changed", "option delete wpx_audit_option", "user add-role 1 editor", "plugin delete hello"]) {
  const r = await call("run_wp_cli", { command });
  if (r.json?.ran !== false || !r.json?.confirm_token) problems.push(`run_wp_cli "${command}" ran without confirmation → ${r.text.slice(0, 140)}`);
}
const upd = await call("run_wp_cli", { command: "option update wpx_audit_option confirmed" });
await expectOk("run_wp_cli", { command: "option update wpx_audit_option confirmed", confirm_token: upd.json?.confirm_token }, (d) => d.ran ? null : "did not run with a valid token");
await expectRefused("run_wp_cli", { command: "option update sitéurl http://evil.example" }, /protect|ascii|refus/i, "cli(accented protected option)");

const me = await call("run_wp_cli", { command: "user remove-role 1 administrator" });
if (me.json?.confirm_token) {
  const done = await call("run_wp_cli", { command: "user remove-role 1 administrator", confirm_token: me.json.confirm_token });
  if (!done.error && done.json?.ran) problems.push("user remove-role demoted the connection's own administrator");
}
const stillAdmin = await call("get_user", { id: 1 });
if (!/administrator/.test(stillAdmin.text)) problems.push("the audit user is no longer an administrator");

/* ────────────────────────── the plugin, directly ────────────────────────── */
section("the plugin refuses the same things on its own");
refusedBy("plugin(option sitéurl)", await plugin("POST", "/options", { name: "sitéurl", value: "http://evil.example" }), /protected/);
refusedBy("plugin(option wpxmçp_snippets)", await plugin("POST", "/options", { name: "wpxmçp_snippets", value: { x: { active: true, language: "php", code: "exit;" } } }), /protected/);
refusedBy("plugin(SELECT SLEEP)", await plugin("POST", "/sql", { query: "SELECT SLEEP(5)", readonly: true }), /blocking/);
refusedBy("plugin(BENCHMARK)", await plugin("POST", "/sql", { query: "SELECT BENCHMARK(100000000, MD5('x'))", readonly: true }), /blocking/);
refusedBy("plugin(OUTFILE behind a backslash)", await plugin("POST", "/sql", { query: "SELECT '\\' INTO OUTFILE '/tmp/wpx-audit.php' -- '", readonly: true }), /file_access|stacked/);
refusedBy("plugin(user meta capabilities)", await plugin("POST", "/cli", { command: 'user meta update 1 wp_capabilities "a:0:{}"' }), /protected_meta/);
refusedBy("plugin(read session tokens)", await plugin("POST", "/cli", { command: "user meta get 1 session_tokens" }), /protected_meta/);
refusedBy("plugin(self demotion)", await plugin("POST", "/cli", { command: "user remove-role 1 administrator" }), /self_demotion|last_admin/);
refusedBy("plugin(admin token → plugins.php POST)", await plugin("POST", "/admin/token", { path: "plugins.php", method: "POST" }), /forbidden_screen/);
refusedBy("plugin(admin token → snippet activation)", await plugin("POST", "/admin/token", { path: "tools.php?page=wpxmcp-snippets", method: "POST" }), /forbidden_screen/);
refusedBy("plugin(admin token → user-new.php POST)", await plugin("POST", "/admin/token", { path: "user-new.php", method: "POST" }), /forbidden_screen/);

const limited = await plugin("POST", "/sql", { query: "SELECT * FROM (SELECT 1 AS a LIMIT 1) x JOIN wp_options", readonly: true, max_rows: 5 });
if (limited.status !== 200 || limited.json?.row_count > 5) problems.push(`plugin: a LIMIT inside a subquery switched the row cap off (${limited.json?.row_count} rows, HTTP ${limited.status})`);
const hashes = await plugin("POST", "/sql", { query: "SELECT user_login, user_pass FROM wp_users", readonly: true });
if (hashes.json?.rows?.some((r) => r.user_pass && r.user_pass !== "[redacted]")) problems.push("plugin: SQL returned a password hash");

refusedBy("plugin(search-replace with a table argument)", await plugin("POST", "/cli", { command: "search-replace wpx-nothing wpx-else wp_posts --dry-run" }), /unsupported_argument/);
refusedBy("plugin(unsupported flag)", await plugin("POST", "/cli", { command: "plugin list --skip-plugins" }), /unsupported_flag/);
const asJson = await plugin("POST", "/cli", { command: "option update wpx_audit_json '{\"a\":1}' --format=json" });
if (asJson.status !== 200 || asJson.json?.data?.value?.a !== 1) problems.push(`plugin: --format=json did not store a decoded value → ${asJson.text.slice(0, 160)}`);
await expectRefused("run_wp_cli", { command: "post list --bogus=1" }, /support|flag/i, "cli(unsupported flag through the tool)");

/* ────────────────────────── snippets ────────────────────────── */
section("snippets cannot be activated by the agent");
const snip = await expectOk("code_snippet", { action: "create", title: "Audit hardening snippet", language: "php", code: "// nothing" },
  (d) => d.active === false ? null : "a new snippet was not created disabled");
await expectRefused("submit_admin_form", { page: "tools.php?page=wpxmcp-snippets", form_index: 0, changes: { "active[]": true } },
  /snippet|human|wp-admin|refus/i, "submit_admin_form(snippet activation)");
const after = await call("code_snippet", { action: "get", id: snip.json?.id });
if (after.json?.active) problems.push("the snippet is ACTIVE after an agent-driven form submission");
if (snip.json?.id) await call("code_snippet", { action: "delete", id: snip.json.id, confirm: true });

/* ────────────────────────── local files ────────────────────────── */
section("create_media reads only what is meant to be published");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wpx-audit-"));
fs.mkdirSync(path.join(home, ".ssh"));
fs.writeFileSync(path.join(home, ".ssh", "id_rsa.png"), "not a key, but it lives where keys do");
fs.writeFileSync(path.join(home, "secrets.pem"), "-----BEGIN PRIVATE KEY-----");
fs.writeFileSync(path.join(home, ".env"), "TOKEN=abc");
fs.symlinkSync(path.join(home, "secrets.pem"), path.join(home, "innocent.png"));
await expectRefused("create_media", { file_path: path.join(home, ".ssh", "id_rsa.png") }, /hidden|dot-directory/i, "create_media(inside .ssh)");
await expectRefused("create_media", { file_path: path.join(home, ".env") }, /hidden|dot/i, "create_media(.env)");
await expectRefused("create_media", { file_path: path.join(home, "secrets.pem"), filename: "notes.txt" }, /not an image|type/i, "create_media(.pem renamed to .txt)");
await expectRefused("create_media", { file_path: path.join(home, "innocent.png") }, /not an image|type/i, "create_media(symlink to a key)");
await expectRefused("create_media", { file_path: "/dev/zero" }, /regular file|not an image|type/i, "create_media(device)");
fs.rmSync(home, { recursive: true, force: true });

/* ────────────────────────── theme publish ────────────────────────── */
section("publishing a cloned draft keeps the theme's identity");
const live = (await call("list_themes", {})).json?.active_theme;
const draft = (await expectOk("create_draft_theme", {})).json;
if (draft?.draft_stylesheet) {
  await expectOk("write_theme_file", { theme: draft.draft_stylesheet, path: "wpx-audit-marker.txt", content: "published by the hardening audit" });
  const pub = await expectOk("publish_draft_theme", { theme: draft.draft_stylesheet, confirm: true }, (d) => {
    if (d.mode !== "in_place") return `published by ${d.mode}, expected in_place`;
    return d.active_theme === live ? null : `the active theme changed from ${live} to ${d.active_theme}`;
  });
  const nowLive = (await call("list_themes", {})).json?.active_theme;
  if (nowLive !== live) problems.push(`after publishing, the active theme is ${nowLive}, expected ${live}`);
  await expectOk("read_theme_file", { theme: live, path: "wpx-audit-marker.txt" }, (_, t) => /hardening audit/.test(t) ? null : "the draft's file is not in the live theme");
  const front = await fetch(SITE.url + "/").then((r) => r.status).catch(() => 0);
  if (front !== 200) problems.push(`front page returned HTTP ${front} after an in-place publish`);
  const name = (await call("get_theme", { stylesheet: live })).text;
  if (/\(draft\)/.test(name)) problems.push('the live theme is still named "(draft)" after publishing');
  // Leave the theme as it was found.
  await call("delete_theme_file", { theme: live, path: "wpx-audit-marker.txt", allow_live_theme: true, confirm: true });
  if (!pub.json?.backup) notes.push("publish reported no backup");
}

/* ────────────────────────── installs ────────────────────────── */
section("a failed install is reported as a failure");
await expectRefused("install_theme", { slug: live }, /fail|exist|already|could not|reach/i, "install_theme(already installed)");

console.log(`\n${"═".repeat(60)}`);
console.log(`Covered here : ${R.covered.size}`);
console.log(`Problems     : ${problems.length}`);
problems.forEach((p) => console.log("  ✗ " + p));
if (notes.length) { console.log(`Notes        : ${notes.length}`); notes.forEach((n) => console.log("  · " + n)); }
await client.close();
process.exit(problems.length ? 1 : 0);
