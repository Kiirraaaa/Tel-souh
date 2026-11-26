/**
 * How big the label of a choice tile may be drawn so that no word is broken in the middle.
 *
 * Neither platform stops a word that is wider than its line from being split across two lines
 * (iOS's `adjustsFontSizeToFit` only shrinks text that would be cut), and French has long ones
 * ("multiconfessionnelle"). So the size is decided here from an estimate of the longest word's
 * width, on the generous side, with no measurement of the device's fonts: what only an iPhone
 * can confirm is that the estimate holds for its system font at every text size.
 */

/** Advance widths in em of the system font's semibold (the selected tile's weight), rounded up. */
const NARROW = new Set("iljíìîïI.,;:'’!|");
const SEMI_NARROW = new Set('frtJ-()/ ');
const WIDE = new Set('mwæœ');
const WIDE_CAPITAL = new Set('MWÆŒ');

function charEm(char: string): number {
  if (NARROW.has(char)) return 0.28;
  if (SEMI_NARROW.has(char)) return 0.4;
  if (WIDE.has(char)) return 0.88;
  if (WIDE_CAPITAL.has(char)) return 0.98;
  if (char !== char.toLowerCase()) return 0.7;
  if (/\d/.test(char)) return 0.62;
  return 0.6;
}

/** The estimated width of `word` in em. */
export function wordEm(word: string): number {
  let em = 0;
  for (const char of word) em += charEm(char);
  return em;
}

/** The widest word of a label, in em (0 for an empty label). */
export function longestWordEm(label: string): number {
  return Math.max(0, ...label.split(/\s+/).map(wordEm));
}

/** The text may grow with the phone's text size up to this much (then a second line is used). */
export const TILE_MAX_FONT_SCALE = 1.6;
/** The label never shrinks below this share of its size; past it, a long word may break. */
export const TILE_MIN_FONT_SCALE = 0.8;

export type TileLabelFit = {
  /** Multiplies the text style's font size (below 1 only when a word does not fit as it is). */
  sizeScale: number;
  /** For `maxFontSizeMultiplier`: how far the phone's text size may enlarge it from there. */
  maxFontSizeMultiplier: number;
};

/**
 * The font size and growth cap for a tile label `width` points wide, drawn at `fontSize`: the
 * longest word must fit on one line whatever the phone's text size, within the limits above.
 * `width` 0 (not measured yet) leaves the label as it is, capped at the usual growth.
 */
export function tileLabelFit(label: string, width: number, fontSize: number): TileLabelFit {
  const longest = longestWordEm(label) * fontSize;
  if (!(width > 0) || !(longest > 0)) {
    return { sizeScale: 1, maxFontSizeMultiplier: TILE_MAX_FONT_SCALE };
  }
  const fits = width / longest;
  if (fits >= 1) {
    return { sizeScale: 1, maxFontSizeMultiplier: Math.min(TILE_MAX_FONT_SCALE, fits) };
  }
  return { sizeScale: Math.max(TILE_MIN_FONT_SCALE, fits), maxFontSizeMultiplier: 1 };
}
