import { z } from "zod";
import { defineTool, fail, ok, siteIdSchema, type ToolContext } from "../lib/tooling.js";
import { audit, consumeConfirmation, fingerprintOp, issueConfirmation } from "../lib/safety.js";
import {
  assertNoRefundStatus,
  assertWooCredentials,
  shapeCoupon,
  shapeCustomer,
  shapeCustomerSummary,
  shapeOrder,
  shapeOrderSummary,
  shapeProduct,
  shapeProductSummary,
  WOO_CUSTOMER_EMAIL_STATUSES,
  WOO_WRITABLE_ORDER_STATUSES,
  wooRequest,
} from "../lib/woo-utils.js";

const includePiiSchema = z
  .boolean()
  .optional()
  .default(false)
  .describe("Set true only when the owner explicitly asks for unmasked customer PII (emails, phones, street addresses). Masked by default.");

const REPORT_ROUTES: Record<string, string> = {
  sales: "/wc/v3/reports/sales",
  top_sellers: "/wc/v3/reports/top_sellers",
  orders_totals: "/wc/v3/reports/orders/totals",
  products_totals: "/wc/v3/reports/products/totals",
  coupons_totals: "/wc/v3/reports/coupons/totals",
  customers_totals: "/wc/v3/reports/customers/totals",
};

export function wooTools(ctx: ToolContext) {
  const { registry } = ctx;
  const site = (id?: string) => registry.resolve(id);

  return [
    defineTool({
      name: "list_orders",
      title: "List WooCommerce orders",
      readOnly: true,
      description:
        "List WooCommerce orders from /wc/v3/orders with filtering by status, customer, product, date range, and search. Customer names and emails are masked unless include_pii is true.",
      schema: {
        site_id: siteIdSchema,
        status: z
          .enum(["any", "pending", "processing", "on-hold", "completed", "cancelled", "refunded", "failed", "trash"])
          .optional()
          .describe("Filter by order status."),
        customer: z.number().int().optional().describe("Filter by customer user ID."),
        product: z.number().int().optional().describe("Filter by product ID."),
        search: z.string().optional().describe("Search orders by order number, customer name, or SKU."),
        after: z.string().optional().describe("ISO 8601 date; only orders created after this timestamp."),
        before: z.string().optional().describe("ISO 8601 date; only orders created before this timestamp."),
        per_page: z.number().int().min(1).max(100).optional().default(20).describe("Results per page (1 to 100)."),
        page: z.number().int().min(1).optional().default(1).describe("Page number to return."),
        orderby: z.enum(["date", "id", "title", "slug", "modified"]).optional().default("date").describe("Sort field."),
        order: z.enum(["asc", "desc"]).optional().default("desc").describe("Sort direction."),
        include_pii: includePiiSchema,
      },
      handler: async ({ site_id, include_pii, ...query }) => {
        const client = site(site_id);
        assertWooCredentials(client, "list_orders");
        const res = await wooRequest<any[]>(client, "/wc/v3/orders", { query });
        const orders = Array.isArray(res.data) ? res.data : [];
        return ok({
          site: client.site.id,
          total: res.total ?? orders.length,
          total_pages: res.totalPages ?? 1,
          page: query.page,
          pii_masked: !include_pii,
          orders: orders.map((o) => shapeOrderSummary(o, include_pii)),
        });
      },
    }),

    defineTool({
      name: "get_order",
      title: "Get a WooCommerce order",
      readOnly: true,
      description:
        "Fetch one WooCommerce order by ID with line items, totals, coupons, and status. Customer email, phone, and street address are masked unless include_pii is true.",
      schema: {
        site_id: siteIdSchema,
        id: z.number().int().positive().describe("WooCommerce order ID."),
        include_pii: includePiiSchema,
      },
      handler: async ({ site_id, id, include_pii }) => {
        const client = site(site_id);
        assertWooCredentials(client, "get_order");
        const res = await wooRequest<any>(client, `/wc/v3/orders/${id}`);
        return ok(shapeOrder(res.data, include_pii));
      },
    }),

    defineTool({
      name: "update_order_status",
      title: "Update WooCommerce order status",
      destructive: true,
      description:
        "Change a WooCommerce order's fulfillment status (pending, processing, on-hold, completed, cancelled, failed). " +
        "Previews first and returns a confirm_token because status changes can email the customer. " +
        "Refuses \"refunded\" because refunds and money movement must be handled by the owner in WooCommerce admin.",
      schema: {
        site_id: siteIdSchema,
        id: z.number().int().positive().describe("WooCommerce order ID."),
        status: z
          .string()
          .min(1)
          .describe("Target order status: pending, processing, on-hold, completed, cancelled, or failed. \"refunded\" is refused."),
        confirm_token: z
          .string()
          .optional()
          .describe("Signed token returned by the preview call. Omit on the first call to preview the change before executing."),
      },
      handler: async ({ site_id, id, status, confirm_token }) => {
        const client = site(site_id);
        const target = status.trim().toLowerCase();
        assertNoRefundStatus(target);

        const allowed: readonly string[] = WOO_WRITABLE_ORDER_STATUSES;
        if (!allowed.includes(target)) {
          return fail(`Unsupported order status "${status}". Allowed values: ${allowed.join(", ")}.`);
        }

        if (client.site.writable === false) {
          throw new Error(
            `Site "${client.site.id}" is configured read-only (writable: false), so "update_order_status" was refused. Flip writable to true in the site config to allow writes.`
          );
        }
        assertWooCredentials(client, "update_order_status");

        const currentRes = await wooRequest<any>(client, `/wc/v3/orders/${id}`);
        const current = currentRes.data;
        const fingerprint = fingerprintOp(["update_order_status", client.site.id, id, target]);

        if (!confirm_token) {
          const token = await issueConfirmation(client.site.id, `order ${id}: ${current.status} -> ${target}`, fingerprint);
          const emailsCustomer = WOO_CUSTOMER_EMAIL_STATUSES.has(target);
          return ok(
            {
              preview: true,
              order_id: id,
              order_number: current.number,
              from_status: current.status,
              to_status: target,
              total: current.total,
              currency: current.currency,
              may_email_customer: emailsCustomer,
              confirm_token: token,
            },
            `Preview only: order #${current.number ?? id} would change from "${current.status}" to "${target}"` +
            `${emailsCustomer ? " (may trigger a customer email)" : ""}. Call again with the same arguments and confirm_token to apply.`
          );
        }

        const check = await consumeConfirmation(confirm_token, fingerprint);
        if (!check.valid) return fail(check.reason ?? "Invalid confirm_token.");

        const updatedRes = await wooRequest<any>(client, `/wc/v3/orders/${id}`, {
          method: "PUT",
          body: { status: target },
        });
        audit({
          site: client.site.id,
          tool: "update_order_status",
          action: "update",
          target: id,
          outcome: "ok",
          detail: `${current.status} -> ${target}`,
        });
        return ok({
          updated: true,
          from_status: current.status,
          to_status: updatedRes.data.status,
          order: shapeOrderSummary(updatedRes.data, false),
        });
      },
    }),

    defineTool({
      name: "list_products",
      title: "List WooCommerce products",
      readOnly: true,
      description:
        "List WooCommerce products from /wc/v3/products with filtering by search term, SKU, status, type, category, stock status, and sale state.",
      schema: {
        site_id: siteIdSchema,
        search: z.string().optional().describe("Search by product title or description."),
        sku: z.string().optional().describe("Exact product SKU filter."),
        status: z.enum(["any", "draft", "pending", "private", "publish"]).optional().describe("Product status filter."),
        type: z.enum(["simple", "grouped", "external", "variable"]).optional().describe("Product type filter."),
        category: z.string().optional().describe("Category term ID as a string."),
        stock_status: z.enum(["instock", "outofstock", "onbackorder"]).optional().describe("Stock status filter."),
        on_sale: z.boolean().optional().describe("True to return only products currently on sale."),
        per_page: z.number().int().min(1).max(100).optional().default(20).describe("Results per page (1 to 100)."),
        page: z.number().int().min(1).optional().default(1).describe("Page number to return."),
        orderby: z.enum(["date", "id", "title", "slug", "modified", "price", "popularity", "rating"]).optional().default("date").describe("Sort field."),
        order: z.enum(["asc", "desc"]).optional().default("desc").describe("Sort direction."),
      },
      handler: async ({ site_id, ...query }) => {
        const client = site(site_id);
        assertWooCredentials(client, "list_products");
        const res = await wooRequest<any[]>(client, "/wc/v3/products", { query });
        const products = Array.isArray(res.data) ? res.data : [];
        return ok({
          site: client.site.id,
          total: res.total ?? products.length,
          total_pages: res.totalPages ?? 1,
          page: query.page,
          products: products.map(shapeProductSummary),
        });
      },
    }),

    defineTool({
      name: "get_product",
      title: "Get a WooCommerce product",
      readOnly: true,
      description:
        "Fetch one WooCommerce product by ID including pricing, stock settings, categories, tags, image URLs, and variation IDs.",
      schema: {
        site_id: siteIdSchema,
        id: z.number().int().positive().describe("WooCommerce product ID."),
      },
      handler: async ({ site_id, id }) => {
        const client = site(site_id);
        assertWooCredentials(client, "get_product");
        const res = await wooRequest<any>(client, `/wc/v3/products/${id}`);
        return ok(shapeProduct(res.data));
      },
    }),

    defineTool({
      name: "list_coupons",
      title: "List WooCommerce coupons",
      readOnly: true,
      description:
        "List WooCommerce coupons from /wc/v3/coupons with optional search or exact coupon code filtering.",
      schema: {
        site_id: siteIdSchema,
        search: z.string().optional().describe("Search coupons by code or description."),
        code: z.string().optional().describe("Filter by exact coupon code."),
        per_page: z.number().int().min(1).max(100).optional().default(20).describe("Results per page (1 to 100)."),
        page: z.number().int().min(1).optional().default(1).describe("Page number to return."),
        orderby: z.enum(["date", "id", "title", "slug", "modified"]).optional().default("date").describe("Sort field."),
        order: z.enum(["asc", "desc"]).optional().default("desc").describe("Sort direction."),
      },
      handler: async ({ site_id, ...query }) => {
        const client = site(site_id);
        assertWooCredentials(client, "list_coupons");
        const res = await wooRequest<any[]>(client, "/wc/v3/coupons", { query });
        const coupons = Array.isArray(res.data) ? res.data : [];
        return ok({
          site: client.site.id,
          total: res.total ?? coupons.length,
          total_pages: res.totalPages ?? 1,
          page: query.page,
          coupons: coupons.map(shapeCoupon),
        });
      },
    }),

    defineTool({
      name: "list_customers",
      title: "List WooCommerce customers",
      readOnly: true,
      description:
        "List WooCommerce customers from /wc/v3/customers. Customer names and emails are masked by default unless include_pii is true.",
      schema: {
        site_id: siteIdSchema,
        search: z.string().optional().describe("Search customers by name, email, or username."),
        email: z.string().optional().describe("Filter by exact customer email."),
        role: z.enum(["all", "administrator", "editor", "author", "contributor", "subscriber", "customer", "shop_manager"]).optional().describe("Filter by user role."),
        per_page: z.number().int().min(1).max(100).optional().default(20).describe("Results per page (1 to 100)."),
        page: z.number().int().min(1).optional().default(1).describe("Page number to return."),
        orderby: z.enum(["id", "name", "registered_date"]).optional().default("id").describe("Sort field."),
        order: z.enum(["asc", "desc"]).optional().default("asc").describe("Sort direction."),
        include_pii: includePiiSchema,
      },
      handler: async ({ site_id, include_pii, ...query }) => {
        const client = site(site_id);
        assertWooCredentials(client, "list_customers");
        const res = await wooRequest<any[]>(client, "/wc/v3/customers", { query });
        const customers = Array.isArray(res.data) ? res.data : [];
        return ok({
          site: client.site.id,
          total: res.total ?? customers.length,
          total_pages: res.totalPages ?? 1,
          page: query.page,
          pii_masked: !include_pii,
          customers: customers.map((c) => shapeCustomerSummary(c, include_pii)),
        });
      },
    }),

    defineTool({
      name: "get_customer",
      title: "Get a WooCommerce customer",
      readOnly: true,
      description:
        "Fetch one WooCommerce customer by ID. Email, phone, names, and street addresses are masked by default unless include_pii is true.",
      schema: {
        site_id: siteIdSchema,
        id: z.number().int().positive().describe("WooCommerce customer user ID."),
        include_pii: includePiiSchema,
      },
      handler: async ({ site_id, id, include_pii }) => {
        const client = site(site_id);
        assertWooCredentials(client, "get_customer");
        const res = await wooRequest<any>(client, `/wc/v3/customers/${id}`);
        return ok(shapeCustomer(res.data, include_pii));
      },
    }),

    defineTool({
      name: "store_report",
      title: "Get WooCommerce store report",
      readOnly: true,
      description:
        "Fetch WooCommerce store reports via /wc/v3/reports: sales summary, top sellers, low-stock products, and order/product/coupon/customer totals.",
      schema: {
        site_id: siteIdSchema,
        report: z
          .enum(["sales", "top_sellers", "low_stock", "orders_totals", "products_totals", "coupons_totals", "customers_totals"])
          .describe("Which store report to fetch."),
        period: z
          .enum(["week", "month", "last_month", "year"])
          .optional()
          .describe("Date range preset for sales and top_sellers reports."),
        date_min: z.string().optional().describe("Start date (YYYY-MM-DD) for sales and top_sellers reports."),
        date_max: z.string().optional().describe("End date (YYYY-MM-DD) for sales and top_sellers reports."),
        low_stock_threshold: z
          .number()
          .int()
          .min(0)
          .max(1000)
          .optional()
          .default(5)
          .describe("Maximum stock_quantity to include when report is low_stock."),
      },
      handler: async ({ site_id, report, period, date_min, date_max, low_stock_threshold }) => {
        const client = site(site_id);
        assertWooCredentials(client, "store_report");

        if (report === "low_stock") {
          const res = await wooRequest<any[]>(client, "/wc/v3/products", {
            query: { per_page: 100, status: "publish" },
          });
          const items = (Array.isArray(res.data) ? res.data : [])
            .filter((p) => p.manage_stock === true && typeof p.stock_quantity === "number" && p.stock_quantity <= low_stock_threshold)
            .sort((a, b) => a.stock_quantity - b.stock_quantity)
            .map(shapeProductSummary);
          return ok({
            site: client.site.id,
            report,
            threshold: low_stock_threshold,
            count: items.length,
            products: items,
          });
        }

        const route = REPORT_ROUTES[report];
        const query: Record<string, unknown> = {};
        if (report === "sales" || report === "top_sellers") {
          if (period) query.period = period;
          if (date_min) query.date_min = date_min;
          if (date_max) query.date_max = date_max;
        }
        const res = await wooRequest<any>(client, route, { query });
        return ok({ site: client.site.id, report, data: res.data });
      },
    }),
  ];
}
