# wpxmcp roadmap

Planned feature work, scoped for contributors. Each item has a tracking issue with a
full breakdown (approach, files to touch, acceptance criteria, how to claim). These are
the gaps worth closing next — identified by comparing wpxmcp against the current field
(see [COMPARISON.md](COMPARISON.md)).

**Want to help?** Pick an issue, comment to claim it, and open a PR. Issues are labelled
by `area:`, `effort:` and `priority:`. New contributors: start with the
[`good first issue`](https://github.com/alokemajumder/wpxmcp/labels/good%20first%20issue).

## At a glance

| # | Item | Effort | Priority | Companion plugin | New credentials |
| --- | --- | --- | --- | --- | --- |
| [#35](https://github.com/alokemajumder/wpxmcp/issues/35) | Tiered toolset (`WPX_TOOLS` profiles) — group allowlist shipped, profiles open | Small | High | No | No |
| [#36](https://github.com/alokemajumder/wpxmcp/issues/36) | On-demand backup trigger + rollback | Medium | High | Yes | No |
| [#37](https://github.com/alokemajumder/wpxmcp/issues/37) | First-class WooCommerce tools | Medium | Medium | No | Optional |
| [#38](https://github.com/alokemajumder/wpxmcp/issues/38) | Read-only analytics (GA4 / GSC / Site Kit) | Med–Large | Medium | No (Site Kit) | Optional |
| [#39](https://github.com/alokemajumder/wpxmcp/issues/39) | Native page-builder editing (Elementor first) | Large | Low | Yes | No |
| [#40](https://github.com/alokemajumder/wpxmcp/issues/40) | Multisite / network admin | Medium | Low | reuse WP-CLI | No |

Suggested order: **#35 → #36 → #37 → #38**, with **#39** and **#40** as tracked epics.

## Conventions every contribution follows

- A tool lives in a `src/tools/*.ts` group and is declared with `defineTool({ … })`
  (`src/lib/tooling.ts`), setting `companion` / `destructive` / `readOnly` / `idempotent`.
- Every parameter needs a `.describe()` — the test suite enforces it.
- Destructive operations use the two-step signed `confirm_token` dry-run
  (`src/lib/safety.ts`); the first call previews, the second applies.
- Tools respect per-site `writable: false`.
- Follow the capability order: Abilities API → REST → WP-CLI → guarded SQL.
- Add a `docs/TOOLS.md` row and, where the workflow is non-trivial, a `load_skill` playbook.
- No money movement by default (refunds/charges/transfers are refused with guidance).

---

## 1. Tiered toolset — `WPX_TOOLS` profiles · [#35](https://github.com/alokemajumder/wpxmcp/issues/35)
**Partly shipped.** `WPX_TOOLS` already takes a comma-separated allowlist of tool groups
(see [CONFIGURATION.md](CONFIGURATION.md#exposing-fewer-tools)); `sites` and `skills` are
always on, and the server instructions say which groups are off. Still open: named
profiles that cut across groups (`seo`, `fleet`, `readonly`), a `WPX_TOOLS_EXCLUDE`
denylist, and keeping `discover_*` on regardless. Pure server-side, in `src/toolset.ts`.
**Good first issue.**

## 2. On-demand backup + rollback · [#36](https://github.com/alokemajumder/wpxmcp/issues/36)
A restore point before destructive work. Adapter over installed backup plugins
(UpdraftPlus, WPvivid, All-in-One WP Migration, BlogVault) — core has no backup API.
`create_backup` (trigger-and-poll via `backup_status`) and `restore_backup`
(`confirm_token` + `writable` gated). Extends `class-wpxmcp-diagnostics.php` `/backups`.

## 3. WooCommerce tools · [#37](https://github.com/alokemajumder/wpxmcp/issues/37)
Orders, products, coupons, stock, `store_report` — over `/wc/v3` with the existing
Application Password (no companion plugin). Refunds/charges out of scope by policy; PII
masked by default; writes preview; products default to draft. New `src/tools/woocommerce.ts`.

## 4. Read-only analytics · [#38](https://github.com/alokemajumder/wpxmcp/issues/38)
`traffic_report` and `search_report`. Phase 1: Site Kit by Google passthrough (zero extra
credentials — best for non-technical users). Phase 2: direct GA4 Data API + Search Console
with a service account in `SiteConfig.analytics`. Jetpack Stats later.

## 5. Native page-builder editing · [#39](https://github.com/alokemajumder/wpxmcp/issues/39)
Structured edits to builder layouts, **Elementor first** (`read_builder_layout`,
`update_builder_element` + cache regen), one builder per release. Needs companion endpoints.
Epic. Current detect-and-warn + skills remain the interim path.

## 6. Multisite / network admin · [#40](https://github.com/alokemajumder/wpxmcp/issues/40)
Super Admin tools — `network_report`, `network_activate_plugin`, `create_subsite`,
network meta — mostly thin wrappers over WP-CLI with dry-run guards. Niche audience.
