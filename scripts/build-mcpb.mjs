/**
 * Builds the MCP Bundle (.mcpb): the stdio server with its production
 * dependencies and a manifest, as one file a desktop client can install and
 * the MCP Registry can point at. Run after `npm run build`.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const stage = path.join(root, "build", "mcpb");
const out = path.join(root, "build", `wpxmcp-${pkg.version}.mcpb`);

if (!fs.existsSync(path.join(root, "dist", "index.js"))) throw new Error("dist/index.js is missing — run `npm run build` first.");

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
fs.cpSync(path.join(root, "dist"), path.join(stage, "dist"), { recursive: true });
for (const file of ["package.json", "package-lock.json", "LICENSE", "README.md"]) fs.copyFileSync(path.join(root, file), path.join(stage, file));

const manifest = JSON.parse(fs.readFileSync(path.join(root, "mcpb", "manifest.json"), "utf8"));
manifest.version = pkg.version; // one source of truth
fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], stage);
fs.rmSync(out, { force: true });
run("npx", ["-y", "@anthropic-ai/mcpb@2.1.2", "pack", stage, out], root);

const sha256 = createHash("sha256").update(fs.readFileSync(out)).digest("hex");
console.log(`\n${path.relative(root, out)}  ${(fs.statSync(out).size / 1024).toFixed(0)} KB\nsha256 ${sha256}`);
