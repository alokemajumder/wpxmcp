import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createMemoryAudit, setPlatform, type AuditEntry, type Platform } from "./lib/platform.js";
import { guessMimeType } from "./lib/client.js";

export const WPX_HOME = process.env.WPX_HOME
  ? path.resolve(process.env.WPX_HOME)
  : path.join(os.homedir(), ".wpxmcp");

/** Stable for the lifetime of this process, used only if the key file is unwritable. */
let cachedProcessKey: string | null = null;
function processKey(): string {
  if (!cachedProcessKey) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    cachedProcessKey = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return cachedProcessKey;
}

/**
 * What `file_path` may read. The path comes from a model that may be acting on
 * text it read on a web page, and the file ends up at a public URL — so this is
 * the line between "upload my screenshot" and "publish my SSH key".
 *
 *  - nothing inside a dot-directory, and no dotfile: ~/.ssh, ~/.aws, ~/.config,
 *    .env, .git and this server's own home are all hidden by convention;
 *  - only media and document types WordPress accepts, judged from the real
 *    file's extension — a key, a database or an extensionless file is refused;
 *  - when WPX_UPLOAD_ROOTS is set, only files under one of those directories.
 */
const LOCAL_UPLOAD_BLOCKED_EXT = new Set([".json", ".xml"]);

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function realOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function assertUploadable(resolved: string) {
  const refuse = (why: string): never => {
    throw new Error(`"${resolved}" was not read: ${why} file_path is for media and documents you mean to publish — use \`url\` or \`base64_data\` for anything else.`);
  };

  if (isInside(realOrSelf(WPX_HOME), resolved)) refuse("it is inside this server's own data directory.");
  if (resolved.split(path.sep).some((segment) => segment.startsWith(".") && segment.length > 1)) {
    refuse("hidden files and anything inside a dot-directory (.ssh, .aws, .config, .env, .git…) are never uploaded.");
  }

  const ext = path.extname(resolved).toLowerCase();
  const mime = guessMimeType(resolved, "");
  if (!ext || LOCAL_UPLOAD_BLOCKED_EXT.has(ext) || mime === "") {
    refuse(`"${ext || "no extension"}" is not an image, audio, video, font or document type.`);
  }

  const roots = (process.env.WPX_UPLOAD_ROOTS ?? "")
    .split(path.delimiter)
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => realOrSelf(r === "~" || r.startsWith("~/") ? path.join(os.homedir(), r.slice(1)) : r));
  if (roots.length) {
    if (!roots.some((root) => isInside(root, resolved))) {
      refuse("it is outside the directories listed in WPX_UPLOAD_ROOTS.");
    }
    return;
  }

  // With no WPX_UPLOAD_ROOTS set, images, audio, video and fonts may be uploaded
  // from anywhere (the ordinary media case), but a document or archive (PDF, CSV,
  // spreadsheet, zip…) is only uploaded from a directory the operator has listed.
  // Otherwise a guessable path like ~/Documents/tax-return.pdf could be read and
  // published by a prompt-injected model.
  const isMedia = /^(image|audio|video|font)\//.test(mime) || ext === ".woff" || ext === ".woff2" || ext === ".ttf" || ext === ".otf" || ext === ".eot";
  if (!isMedia) {
    refuse(`a document or archive ("${ext}") is uploaded only from a directory you list in WPX_UPLOAD_ROOTS. Set that variable to allow this file; images, audio and video upload from anywhere.`);
  }
}

function ensureHome(): string {
  if (!fs.existsSync(WPX_HOME)) fs.mkdirSync(WPX_HOME, { recursive: true, mode: 0o700 });
  return WPX_HOME;
}

/**
 * Local stdio runtime: a real filesystem for the audit log and saved skills,
 * and the ability to read files the user names by path.
 */
/**
 * The path of a skill file, asserted to sit directly inside `dir`. The library
 * already validates the slug, so this is a second line against a name that would
 * escape the skills directory (e.g. "../../x").
 */
function skillFileInside(dir: string, name: string): string {
  const file = path.resolve(dir, `${name}.md`);
  if (path.dirname(file) !== path.resolve(dir)) {
    throw new Error(`Refusing a skill path outside the skills directory.`);
  }
  return file;
}

export function installNodePlatform(): Platform {
  const memory = createMemoryAudit();
  const auditFile = () => path.join(ensureHome(), "audit.log.jsonl");
  const savedSkillsDir = () => path.join(ensureHome(), "skills");
  // Computed without creating anything: installing the platform must not fail
  // (and the server must still start) when the home directory is read-only.
  const savedSkillsPath = path.join(WPX_HOME, "skills");

  const runtime: Platform = {
    kind: "node",
    env: process.env as Record<string, string | undefined>,

    audit(entry: AuditEntry) {
      memory.push(entry);
      if (process.env.WPX_AUDIT === "off") return;
      try {
        // Opened in append mode, so existing history is never rewritten in place.
        fs.appendFileSync(auditFile(), JSON.stringify(entry) + "\n", { mode: 0o600 });
      } catch {
        /* the in-memory ring still has it */
      }
    },

    readAudit(limit: number, site?: string): AuditEntry[] {
      const file = path.join(WPX_HOME, "audit.log.jsonl");
      if (!fs.existsSync(file)) return memory.read(limit, site);
      let lines: string[];
      try {
        // Only the tail: the log is append-only and never rotated, so reading it whole
        // to return a handful of entries blocked the event loop on a long-lived install.
        const TAIL = 1024 * 1024;
        const size = fs.statSync(file).size;
        const fd = fs.openSync(file, "r");
        try {
          const buf = Buffer.alloc(Math.min(size, TAIL));
          fs.readSync(fd, buf, 0, buf.length, size - buf.length);
          lines = buf.toString("utf8").trim().split("\n").filter(Boolean);
          // The first line of a partial read is cut mid-entry.
          if (size > TAIL) lines.shift();
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        return memory.read(limit, site);
      }
      const out: AuditEntry[] = [];
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        try {
          const entry = JSON.parse(lines[i]) as AuditEntry;
          if (!site || entry.site === site) out.push(entry);
        } catch {
          /* skip a malformed line rather than failing the read */
        }
      }
      return out;
    },

    readLocalFile(filePath: string, maxBytes = 128 * 1024 * 1024) {
      const requested = filePath === "~" || filePath.startsWith("~/")
        ? path.join(os.homedir(), filePath.slice(1))
        : path.resolve(filePath);

      if (!fs.existsSync(requested)) {
        throw new Error(
          `No file at "${requested}". file_path is read by the machine running this MCP server, so it must be a path on that machine — for a Mac screenshot that is typically "~/Desktop/Screenshot 2026-08-23 at 2.29.04 PM.png". Quote paths containing spaces.`
        );
      }
      // Everything below judges the real file, so a symlink in an allowed place
      // cannot stand in for a key or a credentials file somewhere else.
      const resolved = fs.realpathSync(requested);
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) throw new Error(`"${resolved}" is a directory, not a file.`);
      // A device or FIFO would block the event loop, or never end.
      if (!stat.isFile()) throw new Error(`"${resolved}" is not a regular file, so it was not read.`);

      assertUploadable(resolved);

      if (stat.size > maxBytes) {
        throw new Error(`That file is ${(stat.size / 1024 / 1024).toFixed(1)} MB, above the ${maxBytes / 1024 / 1024} MB ceiling.`);
      }

      return {
        data: new Uint8Array(fs.readFileSync(resolved)),
        filename: path.basename(resolved),
        contentType: guessMimeType(resolved),
      };
    },

    confirmSecret() {
      // Persisted so a token issued before a restart still verifies afterwards.
      try {
        const file = path.join(ensureHome(), "confirm.key");
        if (fs.existsSync(file)) {
          const existing = fs.readFileSync(file, "utf8").trim();
          if (existing.length >= 32) return existing;
          // An empty or truncated key would sign tokens anyone could forge, so it
          // is never trusted. A fresh one may be another process mid-write.
          if (Date.now() - fs.statSync(file).mtimeMs < 5000) return processKey();
          fs.unlinkSync(file);
        }
        const bytes = new Uint8Array(32);
        crypto.getRandomValues(bytes);
        const key = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        try {
          // "wx": when two servers start together, the first key written wins and
          // both use it, instead of the second overwriting the first's key.
          fs.writeFileSync(file, key, { mode: 0o600, flag: "wx" });
        } catch (e: any) {
          if (e?.code !== "EEXIST") throw e;
          const winner = fs.readFileSync(file, "utf8").trim();
          return winner.length >= 32 ? winner : processKey();
        }
        return key;
      } catch {
        // Read-only home directory: fall back to a per-process key. Tokens then
        // last only as long as the process, which is still correct for stdio.
        return processKey();
      }
    },

    skills: {
      canSave: true,
      savedDir: savedSkillsPath,

      listSaved() {
        const dir = savedSkillsPath;
        if (!fs.existsSync(dir)) return [];
        return fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".md"))
          .map((f) => ({ name: path.basename(f, ".md"), content: fs.readFileSync(path.join(dir, f), "utf8") }));
      },

      save(name: string, content: string) {
        const dir = savedSkillsDir();
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = skillFileInside(dir, name);
        fs.writeFileSync(file, content, { mode: 0o600 });
        return file;
      },

      remove(name: string) {
        const file = skillFileInside(savedSkillsPath, name);
        if (!fs.existsSync(file)) return false;
        fs.unlinkSync(file);
        return true;
      },
    },
  };

  setPlatform(runtime);
  return runtime;
}
