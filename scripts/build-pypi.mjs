/**
 * Builds the PyPI package: the stdio server bundled into one file, wrapped by
 * the Python launcher in python/. Run after `npm run build`.
 *
 *   node scripts/build-pypi.mjs            bundle, then `uv build` into build/pypi
 *   node scripts/build-pypi.mjs --bundle   bundle only
 *
 * PyPI users have no node_modules, so the server and its three dependencies are
 * bundled; nothing is fetched at install or run time.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const py = path.join(root, "python");
const entry = path.join(root, "dist", "index.js");
if (!fs.existsSync(entry)) throw new Error("dist/index.js is missing — run `npm run build` first.");

// One source of truth for the version: package.json.
const stamp = (file, pattern, replacement) => {
  const full = path.join(py, file);
  const before = fs.readFileSync(full, "utf8");
  if (!pattern.test(before)) throw new Error(`Could not find the version line in python/${file}.`);
  fs.writeFileSync(full, before.replace(pattern, replacement));
};
stamp("pyproject.toml", /^version = "[^"]+"$/m, `version = "${pkg.version}"`);
stamp("src/wpxmcp/__init__.py", /^__version__ = "[^"]+"$/m, `__version__ = "${pkg.version}"`);

const out = path.join(py, "src", "wpxmcp", "server.mjs");
await build({
  entryPoints: [entry],
  outfile: out,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  legalComments: "none",
  // Bundled CommonJS dependencies call require() for Node built-ins.
  banner: { js: 'import { createRequire as __wpxCreateRequire } from "node:module";\nconst require = __wpxCreateRequire(import.meta.url);' },
});
// dist/index.js starts with a shebang; it is not wanted mid-file after the banner.
fs.writeFileSync(out, fs.readFileSync(out, "utf8").replace(/^#!.*\n/m, ""));
console.log(`python/src/wpxmcp/server.mjs  ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);

fs.copyFileSync(path.join(root, "LICENSE"), path.join(py, "LICENSE"));

if (!process.argv.includes("--bundle")) {
  const dist = path.join(root, "build", "pypi");
  fs.rmSync(dist, { recursive: true, force: true });
  execFileSync("uv", ["build", "--out-dir", dist], { cwd: py, stdio: "inherit" });
  for (const f of fs.readdirSync(dist)) console.log(`build/pypi/${f}  ${(fs.statSync(path.join(dist, f)).size / 1024).toFixed(0)} KB`);
}
