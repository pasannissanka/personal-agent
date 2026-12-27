/**
 * @hn/tokens: Design tokens.
 * Zone: client · Workstream: WS07 · Constraints: C-24
 * Architecture: docs/architecture/09-generated-ui.md
 */
export const PACKAGE_NAME = "@hn/tokens" as const;

export type Hex = `#${string}`;

/** What a colour says. Surface specs name a tone, never a colour. */
export const TONES = ["accent", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];

/**
 * The shape makes the contrast rule checkable: every `text` colour may stand on every `surface`, and `onFill`
 * stands on the `fill` of the same name. A new colour is in the check as soon as it is in a theme.
 */
export type ColorTokens = {
  /** Backgrounds: the page, a card on it, and a well such as a text field. */
  readonly surface: Readonly<Record<"page" | "card" | "well", Hex>>;
  readonly text: Readonly<Record<"primary" | "secondary" | Tone, Hex>>;
  /** Solid backgrounds, such as a button or a badge. */
  readonly fill: Readonly<Record<"neutral" | Tone, Hex>>;
  readonly onFill: Readonly<Record<"neutral" | Tone, Hex>>;
  /** Lines. `divider` only decorates; `control` and `focus` must be seen to use the screen. */
  readonly line: Readonly<Record<"divider" | "control" | "focus", Hex>>;
};

const light: ColorTokens = {
  surface: { page: "#f4f6f3", card: "#ffffff", well: "#e9ede8" },
  text: {
    primary: "#17201c",
    secondary: "#4c5952",
    accent: "#0b5c55",
    success: "#22601f",
    warning: "#7a4a00",
    danger: "#a3241b",
  },
  fill: {
    neutral: "#dbe2dc",
    accent: "#0b5c55",
    success: "#22601f",
    warning: "#f2b84b",
    danger: "#a3241b",
  },
  onFill: {
    neutral: "#17201c",
    accent: "#ffffff",
    success: "#ffffff",
    warning: "#17201c",
    danger: "#ffffff",
  },
  line: { divider: "#d3dad4", control: "#68766e", focus: "#0b5c55" },
};

const dark: ColorTokens = {
  surface: { page: "#101513", card: "#1a211e", well: "#262f2b" },
  text: {
    primary: "#e8eeea",
    secondary: "#abb8b0",
    accent: "#6fd0c4",
    success: "#8fd087",
    warning: "#f2b84b",
    danger: "#ff9f94",
  },
  fill: {
    neutral: "#35403b",
    accent: "#6fd0c4",
    success: "#8fd087",
    warning: "#f2b84b",
    danger: "#ff9f94",
  },
  onFill: {
    neutral: "#e8eeea",
    accent: "#101513",
    success: "#101513",
    warning: "#101513",
    danger: "#101513",
  },
  line: { divider: "#35403b", control: "#7f8d85", focus: "#6fd0c4" },
};

/** Sizes are density-independent pixels, before the reader's own text scaling. */
export const type = {
  family: { text: "system-ui", mono: "ui-monospace" },
  style: {
    caption: { size: 12, line: 16, weight: 400 },
    label: { size: 14, line: 20, weight: 600 },
    body: { size: 16, line: 24, weight: 400 },
    heading: { size: 20, line: 28, weight: 600 },
    title: { size: 28, line: 36, weight: 600 },
    figure: { size: 40, line: 48, weight: 600 },
  },
} as const;

/** Gaps and padding, in density-independent pixels. */
export const space = { none: 0, xs: 4, s: 8, m: 16, l: 24, xl: 40 } as const;

/** Corners, in density-independent pixels. `full` is more than half of any height here, so the ends are round. */
export const radius = { s: 6, m: 12, full: 999 } as const;

/** Widths of lines, and sizes of parts that are not text. `touch` is the least height of what a finger presses. */
export const size = { line: 1, mark: 4, bar: 8, touch: 48 } as const;

export type Theme = {
  readonly color: ColorTokens;
  readonly type: typeof type;
  readonly space: typeof space;
  readonly radius: typeof radius;
  readonly size: typeof size;
};

export const THEME_NAMES = ["light", "dark"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

export const themes: Readonly<Record<ThemeName, Theme>> = {
  light: { color: light, type, space, radius, size },
  dark: { color: dark, type, space, radius, size },
};
