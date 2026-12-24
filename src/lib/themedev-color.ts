/**
 * Colour parsing and WCAG contrast maths. Pure TypeScript, no platform APIs,
 * so it runs identically on Node and Workers.
 */

export interface RGBA {
  r: number;
  g: number;
  b: number;
  /** 0–1 */
  a: number;
}

/** Every CSS named colour (CSS Color 4). Unknown names are treated as unparseable, never guessed. */
const NAMED: Record<string, string> = {
  aliceblue: "#f0f8ff", antiquewhite: "#faebd7", aqua: "#00ffff", aquamarine: "#7fffd4", azure: "#f0ffff",
  beige: "#f5f5dc", bisque: "#ffe4c4", black: "#000000", blanchedalmond: "#ffebcd", blue: "#0000ff",
  blueviolet: "#8a2be2", brown: "#a52a2a", burlywood: "#deb887", cadetblue: "#5f9ea0", chartreuse: "#7fff00",
  chocolate: "#d2691e", coral: "#ff7f50", cornflowerblue: "#6495ed", cornsilk: "#fff8dc", crimson: "#dc143c",
  cyan: "#00ffff", darkblue: "#00008b", darkcyan: "#008b8b", darkgoldenrod: "#b8860b", darkgray: "#a9a9a9",
  darkgreen: "#006400", darkgrey: "#a9a9a9", darkkhaki: "#bdb76b", darkmagenta: "#8b008b", darkolivegreen: "#556b2f",
  darkorange: "#ff8c00", darkorchid: "#9932cc", darkred: "#8b0000", darksalmon: "#e9967a", darkseagreen: "#8fbc8f",
  darkslateblue: "#483d8b", darkslategray: "#2f4f4f", darkslategrey: "#2f4f4f", darkturquoise: "#00ced1", darkviolet: "#9400d3",
  deeppink: "#ff1493", deepskyblue: "#00bfff", dimgray: "#696969", dimgrey: "#696969", dodgerblue: "#1e90ff",
  firebrick: "#b22222", floralwhite: "#fffaf0", forestgreen: "#228b22", fuchsia: "#ff00ff", gainsboro: "#dcdcdc",
  ghostwhite: "#f8f8ff", gold: "#ffd700", goldenrod: "#daa520", gray: "#808080", green: "#008000",
  greenyellow: "#adff2f", grey: "#808080", honeydew: "#f0fff0", hotpink: "#ff69b4", indianred: "#cd5c5c",
  indigo: "#4b0082", ivory: "#fffff0", khaki: "#f0e68c", lavender: "#e6e6fa", lavenderblush: "#fff0f5",
  lawngreen: "#7cfc00", lemonchiffon: "#fffacd", lightblue: "#add8e6", lightcoral: "#f08080", lightcyan: "#e0ffff",
  lightgoldenrodyellow: "#fafad2", lightgray: "#d3d3d3", lightgreen: "#90ee90", lightgrey: "#d3d3d3", lightpink: "#ffb6c1",
  lightsalmon: "#ffa07a", lightseagreen: "#20b2aa", lightskyblue: "#87cefa", lightslategray: "#778899", lightslategrey: "#778899",
  lightsteelblue: "#b0c4de", lightyellow: "#ffffe0", lime: "#00ff00", limegreen: "#32cd32", linen: "#faf0e6",
  magenta: "#ff00ff", maroon: "#800000", mediumaquamarine: "#66cdaa", mediumblue: "#0000cd", mediumorchid: "#ba55d3",
  mediumpurple: "#9370db", mediumseagreen: "#3cb371", mediumslateblue: "#7b68ee", mediumspringgreen: "#00fa9a", mediumturquoise: "#48d1cc",
  mediumvioletred: "#c71585", midnightblue: "#191970", mintcream: "#f5fffa", mistyrose: "#ffe4e1", moccasin: "#ffe4b5",
  navajowhite: "#ffdead", navy: "#000080", oldlace: "#fdf5e6", olive: "#808000", olivedrab: "#6b8e23",
  orange: "#ffa500", orangered: "#ff4500", orchid: "#da70d6", palegoldenrod: "#eee8aa", palegreen: "#98fb98",
  paleturquoise: "#afeeee", palevioletred: "#db7093", papayawhip: "#ffefd5", peachpuff: "#ffdab9", peru: "#cd853f",
  pink: "#ffc0cb", plum: "#dda0dd", powderblue: "#b0e0e6", purple: "#800080", rebeccapurple: "#663399",
  red: "#ff0000", rosybrown: "#bc8f8f", royalblue: "#4169e1", saddlebrown: "#8b4513", salmon: "#fa8072",
  sandybrown: "#f4a460", seagreen: "#2e8b57", seashell: "#fff5ee", sienna: "#a0522d", silver: "#c0c0c0",
  skyblue: "#87ceeb", slateblue: "#6a5acd", slategray: "#708090", slategrey: "#708090", snow: "#fffafa",
  springgreen: "#00ff7f", steelblue: "#4682b4", tan: "#d2b48c", teal: "#008080", thistle: "#d8bfd8",
  tomato: "#ff6347", turquoise: "#40e0d0", violet: "#ee82ee", wheat: "#f5deb3", white: "#ffffff",
  whitesmoke: "#f5f5f5", yellow: "#ffff00", yellowgreen: "#9acd32",
  transparent: "#00000000",
};

/** Keywords that are valid colour values but cannot be resolved statically. */
export const DYNAMIC_COLOR_KEYWORDS = new Set([
  "currentcolor", "inherit", "initial", "unset", "revert", "revert-layer", "none",
  // CSS system colours: valid, but decided by the visitor's browser and theme.
  "accentcolor", "accentcolortext", "activetext", "buttonborder", "buttonface", "buttontext", "canvas", "canvastext",
  "field", "fieldtext", "graytext", "highlight", "highlighttext", "linktext", "mark", "marktext", "selecteditem",
  "selecteditemtext", "visitedtext",
]);

/**
 * The slug WordPress uses in a preset's CSS variable and class. Core runs
 * slugs through _wp_to_kebab_case, which also splits letters from digits:
 * "accent2" becomes "accent-2", "myColor" becomes "my-color".
 */
export function presetSlug(slug: string): string {
  return String(slug)
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([A-Za-z])([0-9])/g, "$1-$2")
    .replace(/([0-9])([A-Za-z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}

function channel(token: string, scale: number): number | null {
  const t = token.trim();
  if (!t) return null;
  if (t === "none") return 0;
  if (t.endsWith("%")) {
    const n = Number(t.slice(0, -1));
    return Number.isFinite(n) ? clamp((n / 100) * scale, 0, scale) : null;
  }
  const n = Number(t);
  return Number.isFinite(n) ? clamp(n, 0, scale) : null;
}

function alphaToken(token: string | undefined): number | null {
  if (token === undefined) return 1;
  const t = token.trim();
  if (t.endsWith("%")) {
    const n = Number(t.slice(0, -1));
    return Number.isFinite(n) ? clamp(n / 100, 0, 1) : null;
  }
  const n = Number(t);
  return Number.isFinite(n) ? clamp(n, 0, 1) : null;
}

/** Splits "r g b / a" and "r, g, b, a" argument lists. */
function splitArgs(inner: string): { parts: string[]; alpha?: string } | null {
  let body = inner.trim();
  let alpha: string | undefined;
  const slash = body.indexOf("/");
  if (slash >= 0) {
    alpha = body.slice(slash + 1).trim();
    body = body.slice(0, slash).trim();
  }
  const parts = body.includes(",") ? body.split(",").map((p) => p.trim()) : body.split(/\s+/);
  if (alpha === undefined && parts.length === 4) alpha = parts.pop();
  if (parts.length !== 3) return null;
  return { parts, alpha };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb: [number, number, number];
  if (hue < 60) rgb = [c, x, 0];
  else if (hue < 120) rgb = [x, c, 0];
  else if (hue < 180) rgb = [0, c, x];
  else if (hue < 240) rgb = [0, x, c];
  else if (hue < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return [(rgb[0] + m) * 255, (rgb[1] + m) * 255, (rgb[2] + m) * 255];
}

/**
 * Parses a literal CSS colour: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb()/rgba(),
 * hsl()/hsla() and common named colours. Returns null for anything else
 * (var(), color-mix(), currentColor…), which callers treat as "cannot resolve".
 */
export function parseColor(input: unknown): RGBA | null {
  if (typeof input !== "string") return null;
  const value = input.trim().toLowerCase();
  if (!value) return null;
  if (NAMED[value]) return parseColor(NAMED[value]);

  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value);
  if (hex) {
    let h = hex[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }

  const fn = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(value);
  if (fn) {
    const args = splitArgs(fn[2]);
    if (!args) return null;
    const a = alphaToken(args.alpha);
    if (a === null) return null;
    if (fn[1].startsWith("rgb")) {
      const [r, g, b] = args.parts.map((p) => channel(p, 255));
      if (r === null || g === null || b === null) return null;
      return { r, g, b, a };
    }
    const h = Number(args.parts[0].replace(/deg$/, ""));
    const s = channel(args.parts[1].endsWith("%") ? args.parts[1] : `${args.parts[1]}%`, 1);
    const l = channel(args.parts[2].endsWith("%") ? args.parts[2] : `${args.parts[2]}%`, 1);
    if (!Number.isFinite(h) || s === null || l === null) return null;
    const [r, g, b] = hslToRgb(h, s, l);
    return { r, g, b, a };
  }
  return null;
}

/**
 * Whether a string is plausibly a valid CSS colour value for theme.json — a
 * literal colour, a CSS variable, a colour function or a dynamic keyword.
 * Used to flag typos like "#12345" or "blu", not to fully validate CSS.
 */
export function isPlausibleCssColor(input: unknown): boolean {
  if (typeof input !== "string") return false;
  const value = input.trim().toLowerCase();
  if (!value) return false;
  if (parseColor(value)) return true;
  if (DYNAMIC_COLOR_KEYWORDS.has(value)) return true;
  if (value.startsWith("#")) return false;
  if (/^var\(\s*--[\w-]+/.test(value) || value.startsWith("var:preset|color|")) return true;
  if (/^(color-mix|oklch|oklab|lab|lch|hwb|color|light-dark|rgb|rgba|hsl|hsla)\(/.test(value)) return /\)\s*$/.test(value);
  return false;
}

/** Alpha-composites `top` over an opaque `bottom`. */
export function composite(top: RGBA, bottom: RGBA): RGBA {
  const a = top.a;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

/** WCAG 2.x relative luminance. */
export function relativeLuminance(c: RGBA): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/**
 * WCAG contrast ratio between a foreground and background. A translucent
 * background is first composited over `canvas` (white by default) and a
 * translucent foreground over the resulting background, as a browser would.
 */
export function contrastRatio(fg: RGBA, bg: RGBA, canvas: RGBA = { r: 255, g: 255, b: 255, a: 1 }): number {
  const solidBg = bg.a < 1 ? composite(bg, canvas.a < 1 ? composite(canvas, { r: 255, g: 255, b: 255, a: 1 }) : canvas) : bg;
  const solidFg = fg.a < 1 ? composite(fg, solidBg) : fg;
  const l1 = relativeLuminance(solidFg);
  const l2 = relativeLuminance(solidBg);
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  // Rounded down: 4.4999 must not be reported as 4.5 and pass AA.
  return Math.floor(ratio * 100 + 1e-9) / 100;
}

export function toHex(c: RGBA): string {
  const h = (n: number) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}${c.a < 1 ? h(c.a * 255) : ""}`;
}

/**
 * Resolves a theme.json / CSS colour reference against a slug → value palette:
 * "var(--wp--preset--color--slug)", "var:preset|color|slug", or a literal.
 * Follows one level of var() fallback. Returns null when it cannot be resolved
 * statically (currentColor, color-mix(), unknown slugs).
 */
export function resolveColorRef(value: unknown, palette: Record<string, string>, depth = 0): RGBA | null {
  if (typeof value !== "string" || depth > 4) return null;
  const v = value.trim();
  const preset = /^var\(\s*--wp--preset--color--([a-z0-9_-]+)\s*(?:,\s*(.+))?\)$/i.exec(v);
  if (preset) {
    const hit = palette[preset[1].toLowerCase()] ?? palette[presetSlug(preset[1])];
    if (hit !== undefined) return resolveColorRef(hit, palette, depth + 1);
    return preset[2] ? resolveColorRef(preset[2], palette, depth + 1) : null;
  }
  const short = /^var:preset\|color\|([a-z0-9_-]+)$/i.exec(v);
  if (short) {
    const hit = palette[short[1].toLowerCase()] ?? palette[presetSlug(short[1])];
    return hit !== undefined ? resolveColorRef(hit, palette, depth + 1) : null;
  }
  return parseColor(v);
}

/** WCAG thresholds: 4.5:1 for normal text, 3:1 for large text and UI components. */
export const AA_NORMAL = 4.5;
export const AA_LARGE = 3;
