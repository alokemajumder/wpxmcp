import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { installNodePlatform, assertUploadable } from "../dist/platform-node.js";
import { SiteRegistry } from "../dist/lib/registry.js";
import { loadConfig } from "../dist/lib/config.js";
import { phpParamName, methodOverride, readLocalFile } from "../dist/lib/client.js";
import { inspectCliCommand, CLI_ALLOWLIST } from "../dist/lib/safety.js";
import { restPolicy, effectiveRestMethod } from "../dist/tools/site.js";
import { protectedOptionReason } from "../dist/tools/power.js";
import { handleMcpRequest, MAX_BODY_BYTES } from "../dist/lib/http-transport.js";
import { buildToolset } from "../dist/toolset.js";
import { findTags, findElements, firstTagWhere, tagAttrs, imageAltSummary } from "../dist/lib/html-scan.js";
import { siteHeadersFor } from "../dist/lib/http-utils.js";

installNodePlatform();

const clientFor = (site) => new SiteRegistry(loadConfig({ WPX_SITES: JSON.stringify([site]) })).resolve();

/* ------------------------- method override ------------------------- */

test("PHP's parameter-name mangling cannot hide a _method override", () => {
  // PHP trims leading spaces and turns ".", " " and an unmatched "[" into "_".
  for (const key of ["_method", ".method", " _method", "_method[]", " .method"]) {
    assert.equal(phpParamName(key).toLowerCase(), "_method", key);
    assert.equal(effectiveRestMethod("GET", "/wp/v2/posts/1", { [key]: "DELETE" }), "DELETE", key);
  }
  assert.equal(methodOverride("/wp/v2/posts/1?.method=delete"), "DELETE");
  assert.equal(methodOverride("/wp/v2/posts", { method: "DELETE" }), undefined, "a plain 'method' parameter is not an override");
});

test("a read-only site refuses an overridden write underneath every tool", async () => {
  const client = clientFor({ id: "ro", url: "https://ro.test", username: "u", appPassword: "p", writable: false });
  await assert.rejects(() => client.request("/wp/v2/posts/1", { method: "GET", query: { ".method": "DELETE" } }), /read-only/);
  await assert.rejects(() => client.request("/wp/v2/posts/1?_method=DELETE"), /read-only/);
});

/* ----------------------------- routes ------------------------------ */

test("a route cannot climb out of the REST API or be redirected by rest_route", () => {
  const client = clientFor({ id: "p", url: "https://h.test/blog" });
  for (const route of ["/wp/v2/../../../other-app/api", "/wp/v2/..\\..\\x", "/wp/v2/%2e%2e/%2e%2e/x", "/wp/v2/./posts"]) {
    assert.throws(() => client.buildUrl(route), /refused/, route);
  }
  // Legitimate shapes still build: template ids, plugin files, dotted slugs.
  assert.match(client.buildUrl("/wp/v2/templates/twentytwentyfive//index"), /templates\/twentytwentyfive\/\/index$/);
  assert.match(client.buildUrl("/wp/v2/plugins/akismet/akismet"), /plugins\/akismet\/akismet$/);
  assert.match(client.buildUrl("/wc/v3/products/12.5"), /12\.5$/);

  const plain = clientFor({ id: "q", url: "https://h.test", restPrefix: "/?rest_route=" });
  const url = new URL(plain.buildUrl("/wp/v2/posts", { rest_route: "/wp/v2/users", per_page: 1 }));
  assert.equal(url.searchParams.get("rest_route"), "/wp/v2/posts", "a caller-supplied rest_route must not replace the route");
  assert.equal(url.searchParams.getAll("rest_route").length, 1);
});

test("a control character or # in a route cannot desync the checked route from the sent one", () => {
  const client = clientFor({ id: "c", url: "https://h.test" });
  // new URL() strips whitespace control chars and drops a # fragment, so these
  // would be checked with the character and sent without it. They must be refused.
  for (const route of ["/wp/v2/users\n", "/wp/v2/users\t", "/wp/v2/users\r", "/wp/v2/users#", "/wpxmcp\t/v1/cli", "/wp/v2/posts/.\t./users", "/wp/v2/users\u0000"]) {
    assert.throws(() => client.buildUrl(route), /refused/, JSON.stringify(route));
  }
  // A clean route with ordinary query still builds.
  assert.match(client.buildUrl("/wp/v2/posts", { status: "draft" }), /wp\/v2\/posts\?status=draft$/);
});

test("a NUL-suffixed _method key cannot smuggle a method override past the guards", () => {
  // PHP truncates the name at NUL, so "_method\0x" would arrive as "_method".
  assert.equal(phpParamName("_method\u0000x").toLowerCase(), "_method");
  assert.equal(methodOverride("/x", { "_method\u0000": "DELETE" }), "DELETE");
  const client = clientFor({ id: "c", url: "https://h.test" });
  assert.throws(() => client.buildUrl("/wp/v2/users/2", { "_method\u0000": "DELETE" }), /refused/);
});

test("a read-only site refuses a plain write even when a tool forgets assertWritable", async () => {
  const client = clientFor({ id: "ro2", url: "https://ro.test", username: "u", appPassword: "p", writable: false });
  await assert.rejects(() => client.request("/wp/v2/posts", { method: "POST", body: {} }), /read-only/);
  await assert.rejects(() => client.request("/wp/v2/posts/1", { method: "DELETE" }), /read-only/);
});

/* ---------------------------- rest_api ----------------------------- */

test("rest_api refuses companion-plugin writes and confirms destructive ones", () => {
  assert.match(restPolicy("POST", "/wpxmcp/v1/sql", {}).refuse ?? "", /dedicated tool/);
  assert.match(restPolicy("POST", "wpxmcp/v1/options", {}).refuse ?? "", /dedicated tool/);
  assert.match(restPolicy("POST", "/WPXMCP/V1/cli", {}).refuse ?? "", /dedicated tool/, "WordPress matches routes case-insensitively");
  assert.match(restPolicy("POST", "//wpxmcp//v1/cli", {}).refuse ?? "", /dedicated tool/);
  assert.match(restPolicy("POST", "/%77pxmcp/v1/cli", {}).refuse ?? "", /dedicated tool/);
  assert.match(restPolicy("POST", "/custom/ns/x", {}, "custom/ns").refuse ?? "", /dedicated tool/, "a configured helperNamespace is honoured");
  assert.match(restPolicy("POST", "/batch/v1", { requests: [{ method: "POST", path: "/wpxmcp/v1/cli" }] }).refuse ?? "", /dedicated tool/);

  assert.deepEqual(restPolicy("GET", "/wpxmcp/v1/options", undefined), {}, "reads are not restricted");
  assert.deepEqual(restPolicy("POST", "/wp/v2/posts", {}), {});
  assert.deepEqual(restPolicy("POST", "/wc/v3/orders", {}), {});

  assert.ok(restPolicy("DELETE", "/wp/v2/posts/5", undefined).confirm);
  assert.ok(restPolicy("DELETE", "/wc/v3/orders/5", undefined).confirm);
  for (const route of ["/wp/v2/users", "/wp/v2/users/3", "/wp/v2/plugins/x/y", "/wp/v2/themes/t", "/wp/v2/settings", "/wp/v2/users/1/application-passwords"]) {
    assert.ok(restPolicy("POST", route, {}).confirm, route);
  }
  assert.ok(restPolicy("POST", "/batch/v1", { requests: [{ method: "DELETE", path: "/wp/v2/posts/1" }] }).confirm);

  // A batch must not fail open: an object-shaped `requests` (which PHP decodes to
  // a list), and a sensitive sub-path hidden behind a control character, are
  // still caught rather than waved through with an empty policy.
  assert.match(restPolicy("POST", "/batch/v1", { requests: { 0: { method: "POST", path: "/wpxmcp/v1/cli" } } }).refuse ?? "", /dedicated tool/);
  assert.ok(restPolicy("POST", "/batch/v1", { requests: { 0: { method: "DELETE", path: "/wp/v2/posts/1" } } }).confirm, "object-shaped batch is inspected");
  assert.ok(restPolicy("POST", "/batch/v1", { requests: "oops" }).confirm, "an uninspectable batch is confirmed, not waved through");
  assert.ok(restPolicy("POST", "/batch/v1", { requests: [{ method: "POST", path: "/wp/v2/users\n" }] }).confirm, "a control char cannot hide a sensitive sub-path");
  assert.ok(restPolicy("POST", "/wp/v2/users\t", {}).confirm, "a control char cannot hide a sensitive route");
});

/* ---------------------------- run_wp_cli --------------------------- */

test("WP-CLI commands that delete, overwrite or grant need confirmation", () => {
  for (const command of ["option update x y", "option delete x", "plugin delete akismet", "post meta delete 1 k", "user add-role 5 administrator", "user remove-role 5 editor", "user meta update 1 k v", "theme activate t", "search-replace a b"]) {
    assert.equal(inspectCliCommand(command).confirm, true, command);
  }
  for (const command of ["option get blogname", "plugin list", "core version", "cache flush", "plugin activate akismet"]) {
    assert.equal(inspectCliCommand(command).confirm, false, command);
  }
  for (const [name, entry] of Object.entries(CLI_ALLOWLIST)) {
    if (entry.confirm) assert.equal(entry.write, true, `${name}: a confirmed command is a write`);
  }
});

test("option names that could alias a protected option are refused", () => {
  assert.ok(protectedOptionReason("sitéurl"));
  assert.ok(protectedOptionReason("défault_role"));
  assert.ok(protectedOptionReason("wpxmçp_snippets"));
  assert.ok(protectedOptionReason("site url"));
  assert.equal(protectedOptionReason("blogdescription"), undefined);
  assert.equal(protectedOptionReason("my_plugin-settings.v2"), undefined);
});

/* ------------------------------ config ----------------------------- */

test("credentials are not sent over plain http to a public host", () => {
  const site = (extra) => JSON.stringify([{ id: "p", username: "u", appPassword: "p", ...extra }]);
  assert.throws(() => loadConfig({ WPX_SITES: site({ url: "http://example.com" }) }), /unencrypted/);
  assert.throws(() => loadConfig({ WPX_SITES: JSON.stringify([{ id: "p", url: "http://example.com", headers: { "CF-Access-Client-Secret": "s" } }]) }), /unencrypted/);
  // Local, private and explicitly-allowed hosts keep working, as do public reads.
  for (const url of ["http://localhost:8080", "http://127.0.0.1:8090", "http://192.168.1.10", "http://10.0.0.4", "http://site.test", "http://wp.local", "http://[::1]:8080"]) {
    assert.equal(loadConfig({ WPX_SITES: site({ url }) }).sites[0].url, url);
  }
  assert.ok(loadConfig({ WPX_SITES: site({ url: "http://example.com", allowInsecureHttp: true }) }).sites[0]);
  assert.ok(loadConfig({ WPX_SITES: JSON.stringify([{ id: "p", url: "http://example.com" }]) }).sites[0], "no credentials, nothing to leak");
  assert.ok(loadConfig({ WPX_SITES: site({ url: "https://example.com" }) }).sites[0]);
});

test("a secret with a stray newline is trimmed or named, never echoed", () => {
  const ok = loadConfig({ WPX_SITES: JSON.stringify([{ id: "p", url: "https://p.test", bearerToken: "tok-123\n" }]) });
  assert.equal(ok.sites[0].bearerToken, "tok-123");
  for (const bad of [{ bearerToken: "sek\nret-VALUE" }, { headers: { "X-Key": "sek\r\nret-VALUE" } }, { username: "u", appPassword: "sek\nret-VALUE" }]) {
    assert.throws(
      () => loadConfig({ WPX_SITES: JSON.stringify([{ id: "p", url: "https://p.test", ...bad }]) }),
      (e) => /line break|control character/.test(e.message) && !e.message.includes("ret-VALUE")
    );
  }
  assert.throws(() => loadConfig({ WPX_SITES: JSON.stringify([{ id: "p", url: "https://p.test", restPrefix: { a: 1 } }]) }), /restPrefix/);
  assert.throws(() => loadConfig({ WPX_SITES: JSON.stringify([{ id: "p", url: "https://p.test", headers: ["x"] }]) }), /headers/);
});

test("READONLY in the environment accepts every boolean spelling", () => {
  for (const value of ["true", "1", "TRUE", "yes", "on"]) {
    const config = loadConfig({ WP_SITE_BLOG_URL: "https://b.test", WP_SITE_BLOG_READONLY: value });
    assert.equal(config.sites[0].writable, false, value);
  }
  assert.equal(loadConfig({ WP_SITE_BLOG_URL: "https://b.test" }).sites[0].writable, true);
  assert.equal(loadConfig({ WP_SITE_BLOG_URL: "https://b.test", WP_SITE_BLOG_READONLY: "false" }).sites[0].writable, true);
  assert.equal(loadConfig({ WORDPRESS_URL: "https://b.test", WORDPRESS_READONLY: "1" }).sites[0].writable, false);
  assert.throws(() => loadConfig({ WP_SITE_BLOG_URL: "https://b.test", WP_SITE_BLOG_READONLY: "maybe" }), /not a boolean/);
});

/* --------------------------- local files --------------------------- */

test("file_path only reads media that is meant to be published", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wpx-test-")));
  try {
    const png = path.join(dir, "shot.png");
    fs.writeFileSync(png, "png-bytes");
    assert.equal(readLocalFile(png).filename, "shot.png");

    fs.mkdirSync(path.join(dir, ".ssh"));
    fs.writeFileSync(path.join(dir, ".ssh", "id_rsa.png"), "k");
    fs.writeFileSync(path.join(dir, ".env"), "k");
    fs.writeFileSync(path.join(dir, "key.pem"), "k");
    fs.writeFileSync(path.join(dir, "noext"), "k");
    fs.writeFileSync(path.join(dir, "creds.json"), "{}");
    fs.symlinkSync(path.join(dir, "key.pem"), path.join(dir, "cover.png"));

    assert.throws(() => readLocalFile(path.join(dir, ".ssh", "id_rsa.png")), /hidden|dot-directory/);
    assert.throws(() => readLocalFile(path.join(dir, ".env")), /hidden/);
    assert.throws(() => readLocalFile(path.join(dir, "key.pem")), /not an image/);
    assert.throws(() => readLocalFile(path.join(dir, "noext")), /not an image/);
    assert.throws(() => readLocalFile(path.join(dir, "creds.json")), /not an image/);
    assert.throws(() => readLocalFile(path.join(dir, "cover.png")), /not an image/, "a symlink is judged by what it points at");
    assert.throws(() => readLocalFile(dir), /directory/);
    assert.throws(() => readLocalFile("/dev/null"), /regular file|not an image/);
    assert.throws(() => readLocalFile(png, 4), /ceiling/, "size is checked before the file is read");

    const previous = process.env.WPX_UPLOAD_ROOTS;
    process.env.WPX_UPLOAD_ROOTS = path.join(dir, "allowed");
    try {
      assert.throws(() => assertUploadable(png), /WPX_UPLOAD_ROOTS/);
      fs.mkdirSync(path.join(dir, "allowed"));
      fs.writeFileSync(path.join(dir, "allowed", "ok.jpg"), "j");
      assert.doesNotThrow(() => assertUploadable(path.join(dir, "allowed", "ok.jpg")));
    } finally {
      if (previous === undefined) delete process.env.WPX_UPLOAD_ROOTS;
      else process.env.WPX_UPLOAD_ROOTS = previous;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("documents and archives upload only from WPX_UPLOAD_ROOTS; media uploads from anywhere", () => {
  const previous = process.env.WPX_UPLOAD_ROOTS;
  delete process.env.WPX_UPLOAD_ROOTS;
  try {
    const home = os.homedir();
    // With no roots set, a document/archive by guessable path is refused…
    assert.throws(() => assertUploadable(path.join(home, "Documents", "taxes.pdf")), /WPX_UPLOAD_ROOTS/);
    assert.throws(() => assertUploadable(path.join(home, "Documents", "passwords.csv")), /WPX_UPLOAD_ROOTS/);
    assert.throws(() => assertUploadable(path.join(home, "archive.zip")), /WPX_UPLOAD_ROOTS/);
    // …while ordinary media is allowed.
    assert.doesNotThrow(() => assertUploadable(path.join(home, "Pictures", "photo.jpg")));
    assert.doesNotThrow(() => assertUploadable(path.join(home, "fonts", "x.woff2")));
  } finally {
    if (previous === undefined) delete process.env.WPX_UPLOAD_ROOTS;
    else process.env.WPX_UPLOAD_ROOTS = previous;
  }
});

/* ------------------------------ skills ----------------------------- */

test("a saved skill cannot shadow a built-in playbook or escape the skills directory", async () => {
  // Both refusals fire before the filesystem is touched, so no WPX_HOME is needed.
  const { saveSkill, deleteSkill } = await import("../dist/lib/skills.js");
  assert.throws(() => saveSkill("accessibility", "x", {}), /built-in/, "a bundled name is protected");
  assert.throws(() => saveSkill("../evil", "x", {}), /not a valid skill name/);
  assert.throws(() => deleteSkill("../../victim/README"), /not a valid skill name/, "a traversal name never reaches the filesystem");
  assert.throws(() => deleteSkill("a/b"), /not a valid skill name/);
});

/* ----------------------------- transport --------------------------- */

test("the body cap holds when no Content-Length is declared", async () => {
  let built = 0;
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (sent++ > MAX_BODY_BYTES / chunk.byteLength + 1) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const request = new Request("https://w.test/mcp", { method: "POST", body, duplex: "half", headers: { "Content-Type": "application/json" } });
  const res = await handleMcpRequest(request, { createServer: () => { built++; throw new Error("should not be reached"); } });
  assert.equal(res.status, 413);
  assert.equal(built, 0, "an oversized body is refused before a server is built");
});

/* ------------------------------ client ----------------------------- */

test("an endless response is abandoned instead of buffered", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    const block = Buffer.alloc(1024 * 1024, 0x20);
    const pump = () => { while (res.write(block)); };
    res.on("drain", pump);
    res.on("error", () => undefined);
    pump();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const client = clientFor({ id: "big", url: `http://127.0.0.1:${server.address().port}` });
    await assert.rejects(() => client.get("/wp/v2/posts"), (e) => e.code === "response_too_large");
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

/* ---------------------------- annotations -------------------------- */

test("every tool that can overwrite or remove is annotated destructive", () => {
  const tools = buildToolset({ registry: new SiteRegistry({ sites: [], defaultSiteId: null, source: "test" }) });
  const hint = (t) => (t.readOnly ? false : t.destructive ?? true);
  for (const name of ["rest_api", "run_wp_cli", "execute_sql_query", "run_ability", "set_option", "set_content_meta", "bulk_update_content", "update_content", "restore_revision", "delete_content"]) {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, name);
    assert.equal(hint(tool), true, `${name} must carry destructiveHint`);
  }
  for (const tool of tools) {
    if (tool.destructive === false) assert.match(tool.name, /^(create_|install_|add_)/, `${tool.name} is marked additive but is not a create/install/add tool`);
    if (tool.readOnly) assert.notEqual(tool.destructive, true, `${tool.name} is both read-only and destructive`);
  }
});

/* ----------------------------- html scan --------------------------- */

test("page metadata is read correctly whatever the attribute order or quoting", () => {
  const html = `<HTML lang="en-GB"><head><title> Hi </title>
    <meta content="Don't miss our sale" name="description">
    <meta name='robots' content=noindex>
    <link href="https://x.test/a/" rel="canonical">
    <metadata name="description" content="wrong"></head>
    <body><h2>Second</h2><h1>First <em>one</em></h1><img src=a.png><img src=b.png alt=""><img src=c.png alt="A cat"></body>`;
  assert.equal(firstTagWhere(html, "meta", "name", "description").content, "Don't miss our sale");
  assert.equal(firstTagWhere(html, "meta", "name", "robots").content, "noindex");
  assert.equal(firstTagWhere(html, "link", "rel", "canonical").href, "https://x.test/a/");
  assert.equal(tagAttrs(findTags(html, "html")[0].tag).lang, "en-GB");
  assert.equal(findElements(html, "title")[0].inner.trim(), "Hi");
  assert.equal(findTags(html, "meta").length, 2, "<metadata> is not <meta>");
  assert.deepEqual(imageAltSummary(html), { total: 3, missing: 1, decorative: 1 });
});

test("hostile markup cannot make the page readers run for seconds", () => {
  for (const unit of ['<meta name="description" ', "<meta ", "<h1>", "<title", "<link rel=", "<img "]) {
    const html = unit.repeat(Math.floor(5_000_000 / unit.length));
    const began = Date.now();
    firstTagWhere(html, "meta", "name", "description");
    firstTagWhere(html, "link", "rel", "canonical");
    findElements(html, "title");
    for (const level of [1, 2, 3, 4, 5, 6]) findElements(html, `h${level}`);
    imageAltSummary(html);
    const took = Date.now() - began;
    assert.ok(took < 3000, `${JSON.stringify(unit)} took ${took} ms`);
  }
});

test("custom site headers are not sent over a plain-http hop of an https site", () => {
  const site = { url: "https://s.test", headers: { "CF-Access-Client-Secret": "s" } };
  assert.deepEqual(siteHeadersFor(site, "https://s.test/x"), site.headers);
  assert.deepEqual(siteHeadersFor(site, new URL("http://s.test/x")), {});
  assert.deepEqual(siteHeadersFor({ url: "http://localhost:8080", headers: { A: "b" } }, "http://localhost:8080/"), { A: "b" });
});

/* ------------------------- helper libraries ------------------------ */

test("the SEO, link, security and accessibility scanners stay fast on hostile HTML", async () => {
  const { parseHead } = await import("../dist/lib/growth-seo.js");
  const { extractLinks } = await import("../dist/lib/growth-links.js");
  const { generatorVersion } = await import("../dist/lib/ops-security.js");
  const { checkAccessibility } = await import("../dist/lib/themedev-html.js");
  const { paletteFromCss } = await import("../dist/lib/themedev-json.js");
  const timed = (label, fn) => {
    const began = Date.now();
    fn();
    const took = Date.now() - began;
    assert.ok(took < 4000, `${label} took ${took} ms`);
  };
  const rep = (unit, bytes) => unit.repeat(Math.floor(bytes / unit.length));
  for (const unit of ["<meta ", "<title>", "<script", '<meta name="generator" ', "<link "]) {
    timed(`parseHead ${unit}`, () => parseHead(rep(unit, 1_500_000)));
    timed(`generatorVersion ${unit}`, () => generatorVersion(rep(unit, 300_000)));
  }
  for (const unit of ["<img ", "<a ", "<!-- wp:"]) timed(`extractLinks ${unit}`, () => extractLinks(rep(unit, 1_500_000), "https://s.test/"));
  timed("paletteFromCss", () => paletteFromCss(rep("--wp--preset--color--x", 1_200_000)));
  timed("deep nesting", () => checkAccessibility(rep("<b>", 300_000), {}));
  assert.doesNotThrow(() => checkAccessibility(rep("<h2>", 100_000), {}));

  assert.equal(generatorVersion('<meta content="WordPress 7.2" name="generator">'), "7.2");
  assert.equal(generatorVersion("<meta name='generator' content='WordPress 6.9.1' />"), "6.9.1");
  assert.equal(generatorVersion('<meta name="generator" content="Elementor 3.1">'), null);
  const head = parseHead('<head><title>A &amp; B</title><meta content="It\'s > fine" name="description"><link href="/c/" rel="canonical"><script type="application/ld+json">{"@type":"Article"}</script></head>');
  assert.equal(head.title, "A & B");
  assert.equal(head.description, "It's > fine");
  assert.equal(head.canonical, "/c/");
  assert.deepEqual(head.schema_types, ["Article"]);
  const links = extractLinks('<a class="x" href="/one">1</a><!-- <a href="/hidden">h</a> --><img alt="" src="/i.png"><a href=\'/two\'>2</a>', "https://s.test/");
  assert.deepEqual(links.map((l) => l.url), ["https://s.test/one", "https://s.test/two", "https://s.test/i.png"]);
});

test("re-posting an admin form keeps what a browser would send", async () => {
  const { parseAdminStructure, buildFormBody } = await import("../dist/lib/plugin-control-html.js");
  const html = `<html><body><h1>İstanbul ayarları</h1><form method="post" action="options.php">
    <input type="hidden" name="_wpnonce" value="abc">
    <textarea name="disallowed_keys">
spam-one
spam two &amp; three
</textarea>
    <input type="hidden" name="keep" value="0"><input type="checkbox" name="keep" value="1" checked>
    <select name="roles[]" multiple><option value="a" selected>A</option><option value="b" selected>B</option><option value="c">C</option></select>
    <input type="text" name="locked" value="x" disabled>
    <input type="text" name="title" value="Old">
    <input type="reset" name="reset" value="Reset">
    <input type="submit" name="danger" class="button" value="Delete everything">
    <input type="submit" name="submit" class="button button-primary" value="Save Changes">
  </form></body></html>`;
  const form = parseAdminStructure(html).forms[0];
  assert.ok(form.fields.find((f) => f.name === "title"), "fields after a textarea survive a page containing İ");
  const { body, changed } = buildFormBody(form, { title: "New", keep: false });
  const sent = new URLSearchParams(body);
  assert.equal(sent.get("disallowed_keys"), "spam-one\nspam two & three\n", "a textarea keeps its line breaks");
  assert.deepEqual(sent.getAll("keep"), ["0"], "unchecking posts only the hidden fallback, never keep=false");
  assert.deepEqual(sent.getAll("roles[]"), ["a", "b"]);
  assert.equal(sent.has("locked"), false);
  assert.equal(sent.has("reset"), false);
  assert.equal(sent.has("danger"), false, "a secondary submit button is never pressed");
  assert.equal(sent.get("submit"), "Save Changes");
  assert.equal(sent.get("title"), "New");
  assert.deepEqual(changed.map((c) => c.name).sort(), ["keep", "title"]);
});

/* ------------------------------ 2.1.1 ------------------------------ */

test("the socket's own resolver refuses a private answer, so rebinding has no window", async () => {
  const { guardedLookup } = await import("../dist/tools/media.js");
  const lookup = (host, allowed = [], options = {}) => new Promise((resolve) => guardedLookup(allowed)(host, options, (err, address) => resolve({ err, address })));
  const refused = await lookup("localhost");
  assert.equal(refused.err?.code, "EPRIVATEADDRESS");
  const allowed = await lookup("localhost", ["localhost"]);
  assert.equal(allowed.err, null);
  assert.ok(typeof allowed.address === "string");
  const all = await lookup("localhost", ["localhost"], { all: true });
  assert.ok(Array.isArray(all.address) && all.address[0].address);
});

test("theme colours: every CSS name, system colours, WordPress's preset slugs, honest rounding", async () => {
  const { parseColor, resolveColorRef, presetSlug, contrastRatio, DYNAMIC_COLOR_KEYWORDS } = await import("../dist/lib/themedev-color.js");
  const { paletteMap } = await import("../dist/lib/themedev-json.js");
  for (const [name, hex] of [["hotpink", [255, 105, 180]], ["darkorange", [255, 140, 0]], ["lightblue", [173, 216, 230]], ["darkslategray", [47, 79, 79]], ["rebeccapurple", [102, 51, 153]]]) {
    const c = parseColor(name);
    assert.deepEqual([c.r, c.g, c.b], hex, name);
  }
  assert.ok(DYNAMIC_COLOR_KEYWORDS.has("canvas") && DYNAMIC_COLOR_KEYWORDS.has("linktext"));
  assert.equal(parseColor("notacolour"), null);
  assert.equal(presetSlug("accent2"), "accent-2");
  assert.equal(presetSlug("myColor"), "my-color");
  assert.equal(presetSlug("base"), "base");
  const palette = paletteMap([{ slug: "accent2", color: "#ff0000", name: "A" }]);
  assert.ok(resolveColorRef("var(--wp--preset--color--accent-2)", palette), "the variable WordPress emits resolves");
  const grey = (v) => ({ r: v, g: v, b: v, a: 1 });
  assert.equal(contrastRatio(grey(118), grey(255)), 4.54);
  assert.equal(contrastRatio(grey(119), grey(255)), 4.47, "never rounded up past the threshold");
});

test("smaller parser fixes hold", async () => {
  const { compareVersions, isLocalHost } = await import("../dist/lib/ops-security.js");
  const { cssToken, phpPrefix } = await import("../dist/lib/theme-scaffold.js");
  const { parseHead } = await import("../dist/lib/growth-seo.js");
  const { extractLinks } = await import("../dist/lib/growth-links.js");
  assert.equal(compareVersions("1.0.0-beta10", "1.0.0-beta2"), 1);
  assert.equal(compareVersions("1.0.0-beta2", "1.0.0-rc1"), -1);
  assert.equal(compareVersions("1.0.0-rc1", "1.0.0"), -1);
  assert.equal(compareVersions("6.10", "6.9"), 1);
  assert.equal(isLocalHost("10.example.com"), false);
  assert.equal(isLocalHost("192.168.evil.com"), false);
  assert.equal(isLocalHost("10.0.0.5"), true);
  assert.equal(isLocalHost("site.test"), true);
  assert.equal(cssToken("rgb(1 2 3", "x"), "rgb1 2 3");
  assert.equal(cssToken("rgb(1 2 3)", "x"), "rgb(1 2 3)");
  assert.equal(phpPrefix("wp"), "theme_wp");
  const head = parseHead('<head><!-- <title>Old</title> --><title>Real</title><meta name="robots" content="index"><meta name="robots" content="noindex"></head>');
  assert.equal(head.title, "Real");
  assert.equal(head.robots.noindex ?? head.robots.index === false, true);
  const links = extractLinks('<script>var a = "<a href=\\"/in-script\\">";</script><textarea><a href="/in-textarea">x</a></textarea><a href="/real">r</a>', "https://s.test/");
  assert.deepEqual(links.map((l) => l.url), ["https://s.test/real"]);
});
