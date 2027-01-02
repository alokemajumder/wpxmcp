import type { ToolContext, ToolSpec } from "./lib/tooling.js";
import { platform } from "./lib/platform.js";

import { siteTools } from "./tools/sites.js";
import { contentTools } from "./tools/content.js";
import { taxonomyTools } from "./tools/taxonomy.js";
import { mediaTools } from "./tools/media.js";
import { userTools } from "./tools/users.js";
import { commentTools } from "./tools/comments.js";
import { pluginTools } from "./tools/plugins.js";
import { themeTools } from "./tools/themes.js";
import { appearanceTools } from "./tools/appearance.js";
import { siteConfigTools } from "./tools/site.js";
import { powerTools } from "./tools/power.js";
import { bulkTools } from "./tools/bulk.js";
import { skillTools } from "./tools/skills.js";
import { opsTools } from "./tools/ops.js";
import { devTools } from "./tools/devtools.js";
import { profilerTools } from "./tools/profiler.js";
import { themeDevTools } from "./tools/themedev.js";
import { growthTools } from "./tools/growth.js";
import { pluginControlTools } from "./tools/plugin-control.js";
import { wooTools } from "./tools/woocommerce.js";

export const VERSION = "2.1.4";

export const INSTRUCTIONS = `wpxmcp manages self-hosted WordPress sites over the REST API.

Start of every substantive task:
  1. load_skill with a description of what you are about to do. Playbooks cover publishing,
     Gutenberg markup, page builders, themes and design, theme.json, SEO, accessibility,
     WooCommerce, plugin settings, launch and migration, site-down incidents, troubleshooting,
     security, performance, developer introspection and fleet maintenance. Page-builder content
     (Elementor, Divi, Beaver Builder, Bricks, Breakdance) lives in builder-specific storage —
     editing it as ordinary HTML corrupts the layout, so load that skill before touching it.
  2. With several sites configured, pass site_id. list_sites shows the ids.

Finding things:
  - find_content_by_url resolves any front-end URL to the content behind it. Use it whenever
    a person hands you a link.
  - discover_content_types / discover_taxonomies before assuming a type exists.
  - discover_rest_routes before calling rest_api. Never invent a route.
  - inspect_plugin shows how to control an installed plugin: its REST routes, abilities,
    settings and admin screens.

Editing:
  - Read before you write. update_content's \`edits\` applies targeted find/replace; an edit
    matching nothing fails loudly.
  - New content is a draft unless you pass status: "publish". Deletes go to the trash.
  - Destructive and bulk operations preview first and return a confirm_token to echo back.

Themes: never edit a live theme. create_draft_theme → edit files → get_preview_url →
publish_draft_theme. diff_global_styles and validate_theme_json before and after design work.

Diagnosing: tail_error_log for errors, profile_url for slow or wrong pages (queries, template,
assets), security_audit for exposure, backup_status before anything risky.

Verification: get_page_html fetches what a visitor actually receives — the only proof a change
reached the front end. If it has not, purge_cache and check again.

Tools for SQL, WP-CLI, theme files, logs, cache, profiling, plugin settings and admin screens
need the wpxmcp companion plugin. test_site reports whether it is installed.`;

/**
 * Named tool groups. A deployment can expose a subset via the WPX_TOOLS env var,
 * which trims the tools/list payload every session pays for. Insertion order is
 * the order tools are registered in.
 */
const TOOL_GROUPS: Record<string, (ctx: ToolContext) => Array<ToolSpec<any>>> = {
  sites: siteTools,
  content: contentTools,
  taxonomy: taxonomyTools,
  media: mediaTools,
  users: userTools,
  comments: commentTools,
  plugins: pluginTools,
  themes: themeTools,
  appearance: appearanceTools,
  "site-settings": siteConfigTools,
  power: powerTools,
  bulk: bulkTools,
  skills: skillTools,
  ops: opsTools,
  devtools: devTools,
  profiler: profilerTools,
  themedev: themeDevTools,
  growth: growthTools,
  "plugin-control": pluginControlTools,
  woo: wooTools,
};

/** Every group name, in registration order. */
export const TOOL_GROUP_NAMES = Object.keys(TOOL_GROUPS);

/**
 * Always present, so the server stays usable and self-describing even when filtered:
 * the instructions open with load_skill and list_sites, so both must exist.
 */
const ALWAYS_ON = new Set(["sites", "skills"]);

function safeToolsEnv(): string | undefined {
  // Read lazily and defensively: buildToolset also runs in tests with no platform.
  try {
    return platform().env.WPX_TOOLS;
  } catch {
    return undefined;
  }
}

/**
 * Resolve which groups to build. `spec` (WPX_TOOLS) is a comma-separated allowlist
 * of group names; empty/unset means every group — the back-compatible default.
 * "sites" is always included; unknown names are ignored with a warning rather than
 * failing startup.
 */
function selectedGroups(spec: string | undefined): string[] {
  if (!spec || !spec.trim()) return TOOL_GROUP_NAMES;
  const requested = new Set(spec.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
  const unknown = [...requested].filter((name) => !(name in TOOL_GROUPS));
  if (unknown.length) {
    console.warn(
      `wpxmcp: WPX_TOOLS lists unknown group(s): ${unknown.join(", ")}. Known groups: ${TOOL_GROUP_NAMES.join(", ")}.`
    );
  }
  return TOOL_GROUP_NAMES.filter((name) => ALWAYS_ON.has(name) || requested.has(name));
}

/** The groups a deployment exposes, after WPX_TOOLS is applied. */
export function activeToolGroups(toolsSpec?: string): string[] {
  return selectedGroups(toolsSpec ?? safeToolsEnv());
}

/**
 * The server instructions for this deployment. They name tools from most groups, so
 * when WPX_TOOLS hides some, say so — otherwise the model is told to call tools it
 * was never given.
 */
export function buildInstructions(toolsSpec?: string): string {
  const groups = activeToolGroups(toolsSpec);
  if (groups.length === TOOL_GROUP_NAMES.length) return INSTRUCTIONS;
  return `${INSTRUCTIONS}

This deployment exposes only these tool groups: ${groups.join(", ")}. A tool named above that is
not in your tool list is switched off here — say so rather than working around it.`;
}

/**
 * The toolset, shared by the stdio and Workers entry points so the two deployments
 * can never drift apart. Pass `toolsSpec` to override WPX_TOOLS (used in tests).
 */
export function buildToolset(ctx: ToolContext, toolsSpec?: string): Array<ToolSpec<any>> {
  const groups = selectedGroups(toolsSpec ?? safeToolsEnv());
  const tools: Array<ToolSpec<any>> = [];
  for (const name of groups) tools.push(...TOOL_GROUPS[name](ctx));

  const seen = new Set<string>();
  for (const tool of tools) {
    if (seen.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
  }
  return tools;
}
