import type { SiteConfig } from "./config.js";
import { encodeBase64, type RequestOptions, type WPResponse, type WordPressClient } from "./client.js";
import { WPError } from "./errors.js";

/**
 * Shared refusal guidance for any money-moving operation (refunds, charges, payments).
 * Kept in one place so PR 1 tools and PR 2 restPolicy return identical wording.
 */
export const WOO_MONEY_REFUSAL_MESSAGE =
  "Refunds, charges, and payment operations are out of scope for wpxmcp and were refused. " +
  "Complete refunds and payment actions manually in WooCommerce admin (WooCommerce -> Orders) " +
  "or in your payment gateway dashboard so money movement always stays owner-controlled.";

/** Order statuses where WooCommerce typically triggers a customer email. */
export const WOO_CUSTOMER_EMAIL_STATUSES = new Set([
  "processing",
  "on-hold",
  "completed",
  "cancelled",
  "failed",
]);

/** Allowed target order statuses for update_order_status (excluding refunded). */
export const WOO_WRITABLE_ORDER_STATUSES = [
  "pending",
  "processing",
  "on-hold",
  "completed",
  "cancelled",
  "failed",
] as const;

export function hasWooCredentials(client: WordPressClient): boolean {
  return client.hasCredentials() || Boolean(client.site.wooConsumerKey && client.site.wooConsumerSecret);
}

/**
 * Builds per-request WooCommerce Basic Auth header when wooConsumerKey and
 * wooConsumerSecret are configured. Uses the Authorization header (never query
 * string params, which leak into server/proxy logs). Returns {} when unset so
 * WordPressClient falls back to the site's normal Application Password or token.
 */
export function wooAuthHeaders(site: Pick<SiteConfig, "wooConsumerKey" | "wooConsumerSecret">): Record<string, string> {
  if (site.wooConsumerKey && site.wooConsumerSecret) {
    return { Authorization: `Basic ${encodeBase64(`${site.wooConsumerKey}:${site.wooConsumerSecret}`)}` };
  }
  return {};
}

export function assertNoRefundStatus(status: string): void {
  if (status.trim().toLowerCase() === "refunded") {
    throw new Error(WOO_MONEY_REFUSAL_MESSAGE);
  }
}

export function assertWooCredentials(client: WordPressClient, action: string): void {
  if (!hasWooCredentials(client)) {
    throw new Error(
      `Site "${client.site.id}" has no credentials configured, so "${action}" cannot access WooCommerce (/wc/v3). ` +
      `Add username + appPassword (with manage_woocommerce), bearerToken, or wooConsumerKey + wooConsumerSecret.`
    );
  }
}

export function redactWooText(
  text: string,
  site: Pick<SiteConfig, "wooConsumerKey" | "wooConsumerSecret">
): string {
  let out = text;
  if (site.wooConsumerKey) out = out.split(site.wooConsumerKey).join("[redacted]");
  if (site.wooConsumerSecret) out = out.split(site.wooConsumerSecret).join("[redacted]");
  return out;
}

export function redactWooSecrets(
  value: unknown,
  site: Pick<SiteConfig, "wooConsumerKey" | "wooConsumerSecret">
): unknown {
  if (!site.wooConsumerKey && !site.wooConsumerSecret) return value;
  if (typeof value === "string") return redactWooText(value, site);
  if (Array.isArray(value)) return value.map((item) => redactWooSecrets(item, site));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactWooSecrets(val, site);
    }
    return out;
  }
  return value;
}

/**
 * Calls a /wc/v3 route through WordPressClient so writable: false, manual
 * redirects, retries, byte caps, and header redaction all apply uniformly.
 */
export async function wooRequest<T = any>(
  client: WordPressClient,
  route: string,
  options: RequestOptions = {}
): Promise<WPResponse<T>> {
  const path = route.startsWith("/") ? route : `/${route}`;
  try {
    return await client.request<T>(path, {
      ...options,
      headers: { ...wooAuthHeaders(client.site), ...(options.headers ?? {}) },
    });
  } catch (err) {
    if (err instanceof WPError) {
      const safeMessage = redactWooText(err.message, client.site);
      const safeUrl = redactWooText(err.url, client.site);
      const safeBody = redactWooSecrets(err.body, client.site);
      if (err.code === "rest_no_route") {
        const wrapped = new WPError(
          `WooCommerce REST API route "${path}" was not found on site "${client.site.id}".`,
          err.status,
          err.code,
          safeUrl,
          err.method,
          safeBody,
          "Confirm WooCommerce is installed and active, pretty permalinks (or restPrefix) are configured, and the wc/v3 namespace is enabled."
        );
        wrapped.retryAfter = err.retryAfter;
        throw wrapped;
      }
      if (safeMessage !== err.message || safeUrl !== err.url || safeBody !== err.body) {
        const wrapped = new WPError(
          safeMessage,
          err.status,
          err.code,
          safeUrl,
          err.method,
          safeBody,
          err.hint ? redactWooText(err.hint, client.site) : undefined
        );
        wrapped.retryAfter = err.retryAfter;
        throw wrapped;
      }
    } else if (err instanceof Error) {
      const safeMessage = redactWooText(err.message, client.site);
      if (safeMessage !== err.message) throw new Error(safeMessage);
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ *
 * PII masking (on by default; caller must explicitly pass include_pii)
 * ------------------------------------------------------------------ */

export function maskEmail(email: unknown): string | undefined {
  if (typeof email !== "string" || !email.trim()) return undefined;
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  if (at <= 0) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

export function maskPhone(phone: unknown): string | undefined {
  if (typeof phone !== "string" || !phone.trim()) return undefined;
  const digits = phone.replace(/\D/g, "");
  if (digits.length <= 4) return "***";
  return `***${digits.slice(-4)}`;
}

function maskNamePart(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const trimmed = value.trim();
  return `${trimmed[0]}***`;
}

export function maskAddress(raw: any, includePii = false) {
  if (!raw || typeof raw !== "object") return undefined;
  if (includePii) {
    return {
      first_name: raw.first_name || undefined,
      last_name: raw.last_name || undefined,
      company: raw.company || undefined,
      address_1: raw.address_1 || undefined,
      address_2: raw.address_2 || undefined,
      city: raw.city || undefined,
      state: raw.state || undefined,
      postcode: raw.postcode || undefined,
      country: raw.country || undefined,
      email: raw.email || undefined,
      phone: raw.phone || undefined,
    };
  }
  return {
    first_name: maskNamePart(raw.first_name),
    last_name: maskNamePart(raw.last_name),
    company: raw.company ? "[redacted]" : undefined,
    address_1: raw.address_1 ? "[redacted]" : undefined,
    address_2: raw.address_2 ? "[redacted]" : undefined,
    city: raw.city || undefined,
    state: raw.state || undefined,
    postcode: raw.postcode ? "[redacted]" : undefined,
    country: raw.country || undefined,
    email: maskEmail(raw.email),
    phone: maskPhone(raw.phone),
  };
}

/* ------------------------------------------------------------------ *
 * Compact response shapers (keeps tokens lean and PII masked)
 * ------------------------------------------------------------------ */

export function shapeOrderSummary(o: any, includePii = false) {
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    currency: o.currency,
    total: o.total,
    date_created: o.date_created,
    customer_id: o.customer_id,
    item_count: Array.isArray(o.line_items) ? o.line_items.reduce((sum: number, item: any) => sum + Number(item.quantity ?? 0), 0) : undefined,
    billing_email: includePii ? (o.billing?.email || undefined) : maskEmail(o.billing?.email),
    billing_name: includePii
      ? [o.billing?.first_name, o.billing?.last_name].filter(Boolean).join(" ") || undefined
      : [maskNamePart(o.billing?.first_name), maskNamePart(o.billing?.last_name)].filter(Boolean).join(" ") || undefined,
  };
}

export function shapeOrder(o: any, includePii = false) {
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    currency: o.currency,
    total: o.total,
    total_tax: o.total_tax,
    discount_total: o.discount_total,
    shipping_total: o.shipping_total,
    payment_method: o.payment_method,
    payment_method_title: o.payment_method_title,
    date_created: o.date_created,
    date_modified: o.date_modified,
    date_paid: o.date_paid,
    date_completed: o.date_completed,
    customer_id: o.customer_id,
    customer_note: o.customer_note || undefined,
    billing: maskAddress(o.billing, includePii),
    shipping: maskAddress(o.shipping, includePii),
    line_items: Array.isArray(o.line_items)
      ? o.line_items.map((item: any) => ({
          id: item.id,
          name: item.name,
          product_id: item.product_id,
          variation_id: item.variation_id || undefined,
          sku: item.sku || undefined,
          quantity: item.quantity,
          total: item.total,
        }))
      : [],
    coupon_lines: Array.isArray(o.coupon_lines)
      ? o.coupon_lines.map((c: any) => ({ code: c.code, discount: c.discount }))
      : [],
    pii_masked: !includePii,
  };
}

export function shapeProductSummary(p: any) {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    type: p.type,
    status: p.status,
    sku: p.sku || undefined,
    price: p.price,
    regular_price: p.regular_price,
    sale_price: p.sale_price || undefined,
    manage_stock: p.manage_stock,
    stock_quantity: p.stock_quantity,
    stock_status: p.stock_status,
    permalink: p.permalink,
  };
}

export function shapeProduct(p: any) {
  return {
    ...shapeProductSummary(p),
    description: typeof p.description === "string" ? p.description.slice(0, 2000) : undefined,
    short_description: typeof p.short_description === "string" ? p.short_description.slice(0, 1000) : undefined,
    virtual: p.virtual,
    downloadable: p.downloadable,
    on_sale: p.on_sale,
    total_sales: p.total_sales,
    categories: Array.isArray(p.categories) ? p.categories.map((c: any) => ({ id: c.id, name: c.name })) : [],
    tags: Array.isArray(p.tags) ? p.tags.map((t: any) => ({ id: t.id, name: t.name })) : [],
    variations: Array.isArray(p.variations) && p.variations.length ? p.variations : undefined,
    images: Array.isArray(p.images) ? p.images.slice(0, 5).map((img: any) => ({ id: img.id, src: img.src, alt: img.alt })) : [],
    date_modified: p.date_modified,
  };
}

export function shapeCoupon(c: any) {
  return {
    id: c.id,
    code: c.code,
    discount_type: c.discount_type,
    amount: c.amount,
    description: c.description || undefined,
    date_expires: c.date_expires || undefined,
    usage_count: c.usage_count,
    usage_limit: c.usage_limit,
    minimum_amount: c.minimum_amount || undefined,
    maximum_amount: c.maximum_amount || undefined,
    individual_use: c.individual_use,
  };
}

export function shapeCustomerSummary(c: any, includePii = false) {
  return {
    id: c.id,
    username: c.username,
    role: c.role,
    first_name: includePii ? (c.first_name || undefined) : maskNamePart(c.first_name),
    last_name: includePii ? (c.last_name || undefined) : maskNamePart(c.last_name),
    email: includePii ? (c.email || undefined) : maskEmail(c.email),
    is_paying_customer: c.is_paying_customer,
    date_created: c.date_created,
    pii_masked: !includePii,
  };
}

export function shapeCustomer(c: any, includePii = false) {
  return {
    ...shapeCustomerSummary(c, includePii),
    billing: maskAddress(c.billing, includePii),
    shipping: maskAddress(c.shipping, includePii),
    date_modified: c.date_modified,
  };
}
