/**
 * Builds the installable companion-plugin zip: `build/wpxmcp-helper-<version>.zip`.
 *
 * WordPress expects a plugin zip to contain a single top-level folder
 * (`wpxmcp-helper/`) with the plugin files inside, so that
 * wp-admin → Plugins → Add New → Upload installs it to
 * `wp-content/plugins/wpxmcp-helper/`.
 *
 * The version is read from the plugin's own header so the zip can never
 * disagree with what the site will display. Development-only files
 * (`.claude/`, editor and OS cruft) are left out.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "wp-plugin", "wpxmcp-helper");
const main = path.join(src, "wpxmcp-helper.php");

const header = fs.readFileSync(main, "utf8");
const m = header.match(/^\s*\*\s*Version:\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?)\s*$/m);
if (!m) throw new Error("Could not read `Version:` from wpxmcp-helper.php header.");
const version = m[1];

const define = header.match(/define\(\s*'WPXMCP_VERSION',\s*'([^']+)'\s*\)/);
if (!define) throw new Error("Could not read WPXMCP_VERSION define from wpxmcp-helper.php.");
if (define[1] !== version) {
  throw new Error(`Version mismatch: header says ${version} but WPXMCP_VERSION is ${define[1]}.`);
}

const readme = fs.readFileSync(path.join(src, "readme.txt"), "utf8");
const stable = readme.match(/^Stable tag:\s*(.+)$/m);
if (!stable || stable[1].trim() !== version) {
  throw new Error(`Version mismatch: header says ${version} but readme.txt Stable tag is ${stable ? stable[1].trim() : "missing"}.`);
}

// Stage a clean copy so excluded files never reach the zip.
const buildDir = path.join(root, "build");
const stage = path.join(buildDir, "plugin-stage");
const staged = path.join(stage, "wpxmcp-helper");
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(staged, { recursive: true });

const EXCLUDE_DIRS = new Set([".claude", ".git", "node_modules"]);
const EXCLUDE_FILES = new Set([".DS_Store"]);
const copy = (from, to) => {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      fs.mkdirSync(path.join(to, entry.name), { recursive: true });
      copy(path.join(from, entry.name), path.join(to, entry.name));
    } else {
      if (EXCLUDE_FILES.has(entry.name) || entry.name.endsWith(".swp")) continue;
      fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
    }
  }
};
copy(src, staged);

const out = path.join(buildDir, `wpxmcp-helper-${version}.zip`);
fs.rmSync(out, { force: true });
// -r recurse, -X drop extra OS attributes for a reproducible-ish archive.
execFileSync("zip", ["-r", "-X", out, "wpxmcp-helper"], { cwd: stage, stdio: "inherit" });
fs.rmSync(stage, { recursive: true, force: true });

const sha256 = createHash("sha256").update(fs.readFileSync(out)).digest("hex");
console.log(`\n${path.relative(root, out)}  ${(fs.statSync(out).size / 1024).toFixed(0)} KB\nsha256 ${sha256}`);
