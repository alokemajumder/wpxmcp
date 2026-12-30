import { test } from "node:test";
import assert from "node:assert/strict";
import { installNodePlatform } from "../dist/platform-node.js";
import { platform, setPlatform } from "../dist/lib/platform.js";
import { inspectSql, issueConfirmation, consumeConfirmation, fingerprintOp } from "../dist/lib/safety.js";
import { stripHtml } from "../dist/lib/tooling.js";
import { WPError } from "../dist/lib/errors.js";
import { SiteRegistry } from "../dist/lib/registry.js";
import { loadConfig } from "../dist/lib/config.js";
import { isPrivateAddress } from "../dist/tools/media.js";

installNodePlatform();

test("an executable comment is refused under either SQL escape mode", () => {
  // Under NO_BACKSLASH_ESCAPES, '\' is a complete string and the comment is live code.
  assert.equal(inspectSql("select '\\' /*! , load_file('/etc/passwd') */ -- '", false).allowed, false);
  assert.equal(inspectSql("select 1 /*!50000 , sleep(30) */", false).allowed, false);
  // Comment-looking text inside an ordinary string stays allowed.
  assert.equal(inspectSql("select * from wp_posts where post_title = 'a /*! b */'", false).allowed, true);
});

test("a confirm token cannot be spent twice by parallel calls sharing a slow store", async () => {
  const original = platform();
  const seen = new Set();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  setPlatform({ ...original, spentTokens: { has: async (h) => (await wait(15), seen.has(h)), add: async (h) => (await wait(15), void seen.add(h)) } });
  try {
    const fp = fingerprintOp(["parallel", 1]);
    const token = await issueConfirmation("site", "summary", fp);
    const results = await Promise.all([1, 2, 3].map(() => consumeConfirmation(token, fp)));
    assert.equal(results.filter((r) => r.valid).length, 1);
  } finally {
    setPlatform(original);
  }
});

test("stripHtml drops script and style bodies even after a character that lowercases to two", () => {
  assert.equal(stripHtml("<p>İstanbul İzmir</p><script>var secret=1</script><style>.a{color:red}</style><p>done</p>").replace(/\s+/g, " ").trim(), "İstanbul İzmir done");
});

test("an error report does not repeat itself or dump an HTML page", () => {
  const plain = new WPError("Not found", 404, "rest_no_route", "https://x/wp-json/a", "GET", { code: "rest_no_route", message: "Not found", data: { status: 404 } });
  assert.doesNotMatch(plain.toReport(), /Response:/);
  const detailed = new WPError("Bad", 400, "rest_invalid_param", "u", "POST", { code: "rest_invalid_param", message: "Bad", data: { status: 400, params: { a: "bad a" } } });
  assert.match(detailed.toReport(), /Response: \{"data":\{"params":\{"a":"bad a"\}\}\}/);
  const html = new WPError("Forbidden", 403, undefined, "u", "GET", "<!doctype html><html><style>x{}</style></html>", "hint");
  assert.doesNotMatch(html.toReport(), /doctype|<style/);
});

test("an empty site_id means the default site", () => {
  const registry = new SiteRegistry(loadConfig({ WORDPRESS_URL: "https://example.com", WORDPRESS_USERNAME: "a", WORDPRESS_APP_PASSWORD: "b" }));
  assert.equal(registry.resolve("").site.id, registry.resolve().site.id);
  assert.equal(registry.resolve("  ").site.id, registry.resolve().site.id);
});

test("WPX_SITES accepts one bare site object", () => {
  const config = loadConfig({ WPX_SITES: JSON.stringify({ id: "solo", url: "https://example.com", username: "a", appPassword: "b" }) });
  assert.deepEqual(config.sites.map((s) => s.id), ["solo"]);
});

test("IPv6 forms that embed a private IPv4 address are private", () => {
  for (const ip of ["::7f00:1", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "2002:7f00:1::", "2002:c0a8:101::1"]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["64:ff9b::808:808", "2002:808:808::1", "2001:4860:4860::8888"]) assert.equal(isPrivateAddress(ip), false, ip);
});

test("a plugin batch endpoint that deletes needs confirmation", async () => {
  const { restPolicy } = await import("../dist/tools/site.js");
  assert.match(restPolicy("POST", "/wc/v3/products/batch", { delete: [1, 2, 3] }).confirm ?? "", /deletes 3 item/);
  assert.equal(restPolicy("POST", "/wc/v3/products/batch", { update: [{ id: 1 }] }).confirm, undefined);
  assert.equal(restPolicy("POST", "/wc/v3/products/batch", { delete: [] }).confirm, undefined);
});

test("a plugin's edition suffix is not a pre-release", async () => {
  const { compareVersions } = await import("../dist/lib/ops-security.js");
  assert.equal(compareVersions("5.2.1-free", "5.2.1"), 0);
  assert.equal(compareVersions("5.2.1-beta2", "5.2.1"), -1);
  assert.equal(compareVersions("1.0-rc1", "1.0-beta3"), 1);
});

test("read-only sites allow the POSTs that only read, and nothing else", async () => {
  const { WordPressClient } = await import("../dist/lib/client.js");
  const client = new WordPressClient({ id: "ro", url: "https://example.invalid", username: "a", appPassword: "b", writable: false });
  const refused = /configured read-only/;
  await assert.rejects(client.post("/wpxmcp/v1/sql", {}), refused);
  await assert.rejects(client.request("/wp/v2/posts", { method: "POST", readIntent: true }), refused);
  await assert.rejects(client.request("/wpxmcp/v1/options", { method: "POST", readIntent: true }), refused);
  await assert.rejects(client.request("/wpxmcp/v1/sql", { method: "POST", readIntent: true, query: { _method: "DELETE" } }), refused);
  // Allowed past the read-only gate: it fails later, on the network, not on the gate.
  await assert.rejects(client.postRead("/wpxmcp/v1/sql", { query: "select 1", readonly: true }), (e) => !refused.test(e.message));
});
