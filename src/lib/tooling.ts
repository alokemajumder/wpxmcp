import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { SiteRegistry } from "./registry.js";
import { WPError } from "./errors.js";
import { asciiLower } from "./html-scan.js";

export interface ToolContext {
  registry: SiteRegistry;
}

export interface CallToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

/** Every content/taxonomy/media tool accepts this so one server can drive many sites. */
export const siteIdSchema = z
  .string()
  .optional()
  .describe(
    // Kept short on purpose: this string is embedded in ~140 tool schemas, so every
    // extra character is paid once per tool in the tools/list payload. list_sites
    // carries the full explanation of ids and the default.
    "Site id from list_sites; omit for the default site."
  );

export function ok(payload: unknown, note?: string): CallToolResult {
  // Compact, not pretty-printed: the model reads every tool result, and two-space
  // indentation adds ~10-30% tokens to a structured payload for no benefit to it.
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return { content: [{ type: "text", text: note ? `${note}\n\n${text}` : text }] };
}

export function fail(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Turns any thrown value into a readable, actionable tool error instead of a stack trace. */
export function toErrorResult(error: unknown): CallToolResult {
  if (error instanceof WPError) return fail(error.toReport());
  if (error instanceof z.ZodError) {
    return fail("Invalid arguments:\n" + error.issues.map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n"));
  }
  if (error instanceof Error) return fail(error.message);
  return fail(String(error));
}

type Handler<S extends z.ZodRawShape> = (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>;

export interface ToolSpec<S extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  schema: S;
  handler: Handler<S>;
  readOnly?: boolean;
  /**
   * Whether the tool can overwrite or remove something. Defaults to true for
   * every tool that is not read-only — the protocol's own default, and what a
   * client's "ask before destructive actions" setting keys on. Set false only
   * for tools that purely add (create_*, install_*).
   */
  destructive?: boolean;
  /**
   * Whether the companion plugin is needed. Only set it when the handler reaches
   * the plugin indirectly; docs otherwise infer it from the handler itself.
   */
  companion?: "required" | "enhanced";
  idempotent?: boolean;
}

/**
 * The `.describe()` text of a parameter, looking through optional/default/
 * nullable wrappers. A model chooses tools and fills arguments by reading these,
 * so the test suite requires one on every parameter.
 */
export function schemaDescription(schema: unknown): string | undefined {
  let current: any = schema;
  for (let depth = 0; current && depth < 6; depth++) {
    if (typeof current.description === "string" && current.description) return current.description;
    current = current._zod?.def?.innerType ?? current.def?.innerType;
  }
  return undefined;
}

export function defineTool<S extends z.ZodRawShape>(spec: ToolSpec<S>): ToolSpec<S> {
  return spec;
}

const SAFE_INT = Number.MAX_SAFE_INTEGER;

/**
 * Strips what Zod's JSON Schema output adds that no model needs: the `$schema` URL
 * (the protocol already defaults to 2020-12) and the ±MAX_SAFE_INTEGER bounds it
 * puts on every `z.number().int()`. Together they were ~13 KB of a tools/list
 * response that every session pays for. Real bounds (`minimum: 1`, `maximum: 100`)
 * are kept. Mutates and returns its argument.
 */
export function pruneJsonSchema<T>(node: T, root = true): T {
  if (Array.isArray(node)) {
    for (const item of node) pruneJsonSchema(item, false);
  } else if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (root) delete obj.$schema;
    if (obj.maximum === SAFE_INT) delete obj.maximum;
    if (obj.minimum === -SAFE_INT) delete obj.minimum;
    for (const value of Object.values(obj)) pruneJsonSchema(value, false);
  }
  return node;
}

/**
 * The tool's input schema, validating exactly as before but describing itself to
 * tools/list through pruneJsonSchema. The conversion is memoised per shape, so a
 * Worker that builds a server per request does not re-convert 150 schemas each time.
 */
const leanCache = new WeakMap<object, unknown>();
function leanInputSchema(shape: z.ZodRawShape) {
  const schema = z.object(shape);
  const std = (schema as any)["~standard"];
  if (!std?.jsonSchema?.input) return schema;
  const lean = {
    ...std,
    jsonSchema: {
      ...std.jsonSchema,
      input: (options: unknown) => {
        let json = leanCache.get(shape);
        if (!json) {
          json = pruneJsonSchema(structuredClone(std.jsonSchema.input(options)));
          leanCache.set(shape, json);
        }
        return json;
      },
    },
  };
  return new Proxy(schema, {
    get: (target, key) => (key === "~standard" ? lean : Reflect.get(target, key, target)),
  });
}

export function registerTools(server: McpServer, tools: Array<ToolSpec<any>>) {
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: leanInputSchema(tool.schema),
        // No annotations.title: the top-level title above takes precedence, so it
        // was the same string sent twice for every tool.
        annotations: {
          readOnlyHint: tool.readOnly ?? false,
          destructiveHint: tool.readOnly ? false : tool.destructive ?? true,
          idempotentHint: tool.idempotent ?? false,
          openWorldHint: true,
        },
      },
      async (args: any) => {
        try {
          return (await tool.handler(args)) as any;
        } catch (error) {
          return toErrorResult(error) as any;
        }
      }
    );
  }
}

/** Keeps tool output small enough to stay useful in a model's context. */
export function trimText(value: unknown, max = 4000): string {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} more characters]` : s;
}

export function stripHtml(html: string): string {
  // A single forward scan, never backtracking. The previous regex approach
  // (`<[^>]+>` and a lazy `<script…</script>`) backtracks quadratically on
  // pathological input such as "<".repeat(100_000), which a fetched page or a
  // tool argument could carry — a denial-of-service. Here each index only moves
  // forward, so the work is linear in the length of the input.
  const n = html.length;
  // ASCII-only lowering: toLowerCase() turns "İ" into two code units, which shifts
  // every later index and let <script>/<style> bodies through on Turkish text.
  const lower = asciiLower(html);
  const out: string[] = [];
  let i = 0;
  let runStart = 0;
  const flushText = (end: number) => {
    if (end > runStart) out.push(html.slice(runStart, end));
  };
  while (i < n) {
    if (html.charCodeAt(i) !== 0x3c /* < */) {
      i++;
      continue;
    }
    flushText(i);
    if (lower.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? n : end + 3;
    } else if (lower.startsWith("<script", i) || lower.startsWith("<style", i)) {
      const tag = lower.startsWith("<script", i) ? "</script" : "</style";
      const close = lower.indexOf(tag, i);
      const gt = close === -1 ? -1 : html.indexOf(">", close);
      i = gt === -1 ? n : gt + 1;
      out.push(" ");
    } else {
      const gt = html.indexOf(">", i);
      i = gt === -1 ? n : gt + 1; // an unterminated "<" drops the rest, as a browser would
      out.push(" ");
    }
    runStart = i;
  }
  flushText(n);

  return out
    .join("")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(html: string): number {
  const text = stripHtml(html);
  return text ? text.split(/\s+/).length : 0;
}

/** WordPress returns most text fields as {rendered, raw}. */
export function unwrap(field: any): string {
  if (field === null || field === undefined) return "";
  if (typeof field === "string") return field;
  if (typeof field === "object") return field.raw ?? field.rendered ?? "";
  return String(field);
}
