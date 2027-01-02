import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../dist/lib/config.js";
import { SiteRegistry } from "../dist/lib/registry.js";
import { installNodePlatform } from "../dist/platform-node.js";
import { buildToolset } from "../dist/toolset.js";
import {
  wooAuthHeaders,
  wooRequest,
  maskEmail,
  maskPhone,
  maskAddress,
  redactWooSecrets,
  WOO_MONEY_REFUSAL_MESSAGE,
} from "../dist/lib/woo-utils.js";
import { wooTools } from "../dist/tools/woocommerce.js";
import { WPError } from "../dist/lib/errors.js";

installNodePlatform();

const DUMMY_CK = "ck_example_key_not_real_1234";
const DUMMY_CS = "cs_example_secret_not_real_5678";

const parse = (res) => {
  const text = res.content[0].text;
  return JSON.parse(text.startsWith("{") ? text : text.split("\n\n").slice(1).join("\n\n"));
};

function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return fn().finally(() => { globalThis.fetch = original; });
}

function makeRegistry(siteOverrides = {}) {
  return new SiteRegistry(
    loadConfig({
      WPX_SITES: JSON.stringify([
        {
          id: "shop",
          url: "https://shop.test",
          username: "admin",
          appPassword: "app password",
          ...siteOverrides,
        },
      ]),
    })
  );
}

function getTool(registry, name) {
  return wooTools({ registry }).find((t) => t.name === name);
}

function sampleOrder(overrides = {}) {
  return {
    id: 101,
    number: "1001",
    status: "processing",
    currency: "USD",
    total: "49.99",
    total_tax: "4.00",
    discount_total: "5.00",
    shipping_total: "0.00",
    payment_method: "stripe",
    payment_method_title: "Card",
    date_created: "2027-01-01T10:00:00",
    date_modified: "2027-01-01T10:05:00",
    date_paid: "2027-01-01T10:01:00",
    date_completed: null,
    customer_id: 7,
    customer_note: "Leave at door",
    billing: {
      first_name: "Jane",
      last_name: "Doe",
      company: "Acme Co",
      address_1: "123 Market St",
      address_2: "Suite 4",
      city: "Austin",
      state: "TX",
      postcode: "78701",
      country: "US",
      email: "jane@example.com",
      phone: "+1 555 123 4567",
    },
    shipping: {
      first_name: "Jane",
      last_name: "Doe",
      address_1: "123 Market St",
      city: "Austin",
      state: "TX",
      postcode: "78701",
      country: "US",
    },
    line_items: [
      { id: 1, name: "Widget", product_id: 55, sku: "WDG-1", quantity: 2, total: "49.99" },
    ],
    coupon_lines: [{ code: "SAVE5", discount: "5.00" }],
    ...overrides,
  };
}

test("config accepts paired wooConsumerKey/wooConsumerSecret and snake_case spellings", () => {
  const camel = loadConfig({
    WPX_SITES: JSON.stringify([
      { id: "s1", url: "https://shop.test", wooConsumerKey: DUMMY_CK, wooConsumerSecret: DUMMY_CS },
    ]),
  });
  assert.equal(camel.sites[0].wooConsumerKey, DUMMY_CK);
  assert.equal(camel.sites[0].wooConsumerSecret, DUMMY_CS);

  const snake = loadConfig({
    WPX_SITES: JSON.stringify([
      { id: "s2", url: "https://shop.test", woo_consumer_key: DUMMY_CK, woo_consumer_secret: DUMMY_CS },
    ]),
  });
  assert.equal(snake.sites[0].wooConsumerKey, DUMMY_CK);
  assert.equal(snake.sites[0].wooConsumerSecret, DUMMY_CS);

  const indexed = loadConfig({
    WP_SITE_SHOP_URL: "https://shop.test",
    WP_SITE_SHOP_WOO_CONSUMER_KEY: DUMMY_CK,
    WP_SITE_SHOP_WOO_CONSUMER_SECRET: DUMMY_CS,
  });
  assert.equal(indexed.sites[0].wooConsumerKey, DUMMY_CK);
  assert.equal(indexed.sites[0].wooConsumerSecret, DUMMY_CS);

  const single = loadConfig({
    WORDPRESS_URL: "https://shop.test",
    WOO_CONSUMER_KEY: DUMMY_CK,
    WOO_CONSUMER_SECRET: DUMMY_CS,
  });
  assert.equal(single.sites[0].wooConsumerKey, DUMMY_CK);
  assert.equal(single.sites[0].wooConsumerSecret, DUMMY_CS);
});

test("config rejects incomplete Woo key pair, control chars, colons, and public http://", () => {
  assert.throws(
    () => loadConfig({ WPX_SITES: JSON.stringify([{ id: "s", url: "https://shop.test", wooConsumerKey: DUMMY_CK }]) }),
    /both wooConsumerKey and wooConsumerSecret/
  );
  assert.throws(
    () => loadConfig({ WPX_SITES: JSON.stringify([{ id: "s", url: "https://shop.test", wooConsumerSecret: DUMMY_CS }]) }),
    /both wooConsumerKey and wooConsumerSecret/
  );
  assert.throws(
    () => loadConfig({ WPX_SITES: JSON.stringify([{ id: "s", url: "https://shop.test", wooConsumerKey: "ck:bad", wooConsumerSecret: DUMMY_CS }]) }),
    /colon, line break or control character/
  );
  assert.throws(
    () => loadConfig({ WPX_SITES: JSON.stringify([{ id: "s", url: "https://shop.test", wooConsumerKey: DUMMY_CK, wooConsumerSecret: "cs\nbad" }]) }),
    /line break or control character/
  );
  assert.throws(
    () => loadConfig({ WPX_SITES: JSON.stringify([{ id: "s", url: "http://public-shop.example.com", wooConsumerKey: DUMMY_CK, wooConsumerSecret: DUMMY_CS }]) }),
    /http:\/\//
  );
  // Local/private hosts still allow http://
  const local = loadConfig({
    WPX_SITES: JSON.stringify([{ id: "s", url: "http://localhost:8080", wooConsumerKey: DUMMY_CK, wooConsumerSecret: DUMMY_CS }]),
  });
  assert.equal(local.sites[0].wooConsumerKey, DUMMY_CK);
});

test("registry.redacted never leaks wooConsumerKey or wooConsumerSecret", () => {
  const registry = makeRegistry({ wooConsumerKey: DUMMY_CK, wooConsumerSecret: DUMMY_CS });
  const view = registry.redacted(registry.sites[0]);
  const dump = JSON.stringify(view);
  assert.equal(view.woo_api_keys, true);
  assert.equal(dump.includes(DUMMY_CK), false);
  assert.equal(dump.includes(DUMMY_CS), false);
});

test("wooAuthHeaders uses Authorization Basic header and falls back cleanly when unset", () => {
  assert.deepEqual(wooAuthHeaders({}), {});
  const headers = wooAuthHeaders({ wooConsumerKey: DUMMY_CK, wooConsumerSecret: DUMMY_CS });
  assert.match(headers.Authorization, /^Basic /);
  const decoded = Buffer.from(headers.Authorization.slice(6), "base64").toString("utf8");
  assert.equal(decoded, `${DUMMY_CK}:${DUMMY_CS}`);
});

test("wooRequest redacts Woo consumer keys from WPError message, url, and body", async () => {
  const registry = makeRegistry({ wooConsumerKey: DUMMY_CK, wooConsumerSecret: DUMMY_CS });
  const client = registry.resolve("shop");

  assert.deepEqual(
    redactWooSecrets({ nested: [`bad ${DUMMY_CK}`, DUMMY_CS] }, client.site),
    { nested: ["bad [redacted]", "[redacted]"] }
  );

  await withFetch(
    async () =>
      new Response(
        JSON.stringify({
          code: "woocommerce_rest_cannot_view",
          message: `Invalid key ${DUMMY_CK} with secret ${DUMMY_CS}`,
          data: { status: 401, echo: DUMMY_CS },
        }),
        { status: 401, headers: { "content-type": "application/json" } }
      ),
    async () => {
      await assert.rejects(
        () => wooRequest(client, "/wc/v3/orders"),
        (err) => {
          assert.ok(err instanceof WPError);
          const dump = `${err.message} ${JSON.stringify(err.body)} ${err.url}`;
          assert.equal(dump.includes(DUMMY_CK), false);
          assert.equal(dump.includes(DUMMY_CS), false);
          assert.match(err.message, /\[redacted\]/);
          return true;
        }
      );
    }
  );
});

test("wooRequest maps rest_no_route to an actionable WooCommerce-inactive hint", async () => {
  const registry = makeRegistry();
  const client = registry.resolve("shop");
  await withFetch(
    async () =>
      new Response(
        JSON.stringify({ code: "rest_no_route", message: "No route was found", data: { status: 404 } }),
        { status: 404, headers: { "content-type": "application/json" } }
      ),
    async () => {
      await assert.rejects(
        () => wooRequest(client, "/wc/v3/orders"),
        (err) => {
          assert.ok(err instanceof WPError);
          assert.equal(err.code, "rest_no_route");
          assert.match(err.hint ?? "", /WooCommerce is installed and active/);
          return true;
        }
      );
    }
  );
});

test("PII masking hides email, phone, name, and street address by default", () => {
  assert.equal(maskEmail("jane@example.com"), "j***@example.com");
  assert.equal(maskPhone("+1 555 123 4567"), "***4567");
  const masked = maskAddress(sampleOrder().billing, false);
  assert.equal(masked.first_name, "J***");
  assert.equal(masked.last_name, "D***");
  assert.equal(masked.address_1, "[redacted]");
  assert.equal(masked.postcode, "[redacted]");
  assert.equal(masked.email, "j***@example.com");
  assert.equal(masked.phone, "***4567");
  assert.equal(masked.city, "Austin");

  const full = maskAddress(sampleOrder().billing, true);
  assert.equal(full.email, "jane@example.com");
  assert.equal(full.address_1, "123 Market St");
});

test("list_orders and get_order mask PII by default and reveal when include_pii is true", async () => {
  const registry = makeRegistry({ wooConsumerKey: DUMMY_CK, wooConsumerSecret: DUMMY_CS });
  const seenAuth = [];
  const seenUrls = [];

  await withFetch(
    async (url, init = {}) => {
      seenUrls.push(String(url));
      seenAuth.push(init.headers?.Authorization ?? "");
      if (String(url).includes("/wc/v3/orders/101")) {
        return new Response(JSON.stringify(sampleOrder()), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify([sampleOrder()]), {
        status: 200,
        headers: { "content-type": "application/json", "x-wp-total": "1", "x-wp-totalpages": "1" },
      });
    },
    async () => {
      const maskedList = parse(await getTool(registry, "list_orders").handler({ page: 1, per_page: 20, orderby: "date", order: "desc", include_pii: false }));
      assert.equal(maskedList.pii_masked, true);
      assert.equal(maskedList.orders[0].billing_email, "j***@example.com");
      assert.equal(JSON.stringify(maskedList).includes("jane@example.com"), false);

      const unmaskedOrder = parse(await getTool(registry, "get_order").handler({ id: 101, include_pii: true }));
      assert.equal(unmaskedOrder.pii_masked, false);
      assert.equal(unmaskedOrder.billing.email, "jane@example.com");
      assert.equal(unmaskedOrder.billing.address_1, "123 Market St");
    }
  );

  // Uses Authorization header, never consumer_key/consumer_secret query params.
  for (const url of seenUrls) {
    assert.equal(url.includes("consumer_key"), false);
    assert.equal(url.includes("consumer_secret"), false);
  }
  assert.ok(seenAuth.every((h) => h === `Basic ${Buffer.from(`${DUMMY_CK}:${DUMMY_CS}`).toString("base64")}`));
});

test("update_order_status refuses refunded, enforces preview + confirm_token, and rejects bad tokens", async () => {
  const registry = makeRegistry();
  const tool = getTool(registry, "update_order_status");

  await assert.rejects(
    () => tool.handler({ id: 101, status: "refunded" }),
    (err) => err.message === WOO_MONEY_REFUSAL_MESSAGE
  );

  const calls = [];
  await withFetch(
    async (url, init = {}) => {
      calls.push({ method: init.method ?? "GET", url: String(url), body: init.body });
      if ((init.method ?? "GET") === "PUT") {
        const body = JSON.parse(init.body);
        return new Response(JSON.stringify(sampleOrder({ status: body.status })), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(sampleOrder({ status: "processing" })), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    async () => {
      const preview = parse(await tool.handler({ id: 101, status: "completed" }));
      assert.equal(preview.preview, true);
      assert.equal(preview.from_status, "processing");
      assert.equal(preview.to_status, "completed");
      assert.equal(preview.may_email_customer, true);
      assert.ok(preview.confirm_token);
      assert.equal(calls.some((c) => c.method === "PUT"), false);

      const bad = await tool.handler({ id: 101, status: "completed", confirm_token: "bad-token" });
      assert.equal(bad.isError, true);
      assert.equal(calls.some((c) => c.method === "PUT"), false);

      const applied = parse(await tool.handler({ id: 101, status: "completed", confirm_token: preview.confirm_token }));
      assert.equal(applied.updated, true);
      assert.equal(applied.from_status, "processing");
      assert.equal(applied.to_status, "completed");
      assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
    }
  );
});

test("writable: false blocks update_order_status and wooRequest PUT through WordPressClient.request", async () => {
  const registry = makeRegistry({ writable: false });
  const client = registry.resolve("shop");
  const tool = getTool(registry, "update_order_status");

  let fetchCalls = 0;
  await withFetch(
    async () => {
      fetchCalls++;
      return new Response(JSON.stringify(sampleOrder()), { status: 200, headers: { "content-type": "application/json" } });
    },
    async () => {
      await assert.rejects(() => tool.handler({ id: 101, status: "completed" }), /read-only/);
      await assert.rejects(
        () => wooRequest(client, "/wc/v3/orders/101", { method: "PUT", body: { status: "completed" } }),
        /read-only/
      );
    }
  );
  assert.equal(fetchCalls, 0);
});

test("WPX_TOOLS=woo exposes only sites, skills, and the 9 WooCommerce tools", () => {
  const registry = makeRegistry();
  const tools = buildToolset({ registry }, "woo");
  const wooNames = tools.map((t) => t.name).filter((n) =>
    [
      "list_orders",
      "get_order",
      "update_order_status",
      "list_products",
      "get_product",
      "list_coupons",
      "list_customers",
      "get_customer",
      "store_report",
    ].includes(n)
  );
  assert.equal(wooNames.length, 9);
  assert.ok(tools.some((t) => t.name === "list_sites"));
  assert.ok(tools.some((t) => t.name === "load_skill"));
  assert.ok(!tools.some((t) => t.name === "run_sql"));
});
