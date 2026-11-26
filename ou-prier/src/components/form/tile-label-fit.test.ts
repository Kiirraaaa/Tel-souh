import { en } from '@/i18n/locales/en';
import { fr } from '@/i18n/locales/fr';

import {
  TILE_MAX_FONT_SCALE,
  TILE_MIN_FONT_SCALE,
  longestWordEm,
  tileLabelFit,
  wordEm,
} from './tile-label-fit';

/** A tile's label on a 390 pt wide iPhone (a 358 pt grid), drawn at 15 pt. */
const PHONE_WIDTH = 143.5;
const SIZE = 15;

describe('word widths', () => {
  it('counts narrow letters as narrower than wide ones', () => {
    expect(wordEm('ill')).toBeLessThan(wordEm('mmm'));
    expect(wordEm('')).toBe(0);
  });

  it('takes the widest word of a label', () => {
    expect(longestWordEm('Salle multiconfessionnelle')).toBe(wordEm('multiconfessionnelle'));
    expect(longestWordEm('')).toBe(0);
  });
});

describe('tileLabelFit', () => {
  it('leaves a label alone until the tile is measured', () => {
    expect(tileLabelFit('Salle multiconfessionnelle', 0, SIZE)).toEqual({
      sizeScale: 1,
      maxFontSizeMultiplier: TILE_MAX_FONT_SCALE,
    });
  });

  it('lets short words grow up to the usual cap', () => {
    expect(tileLabelFit('Autre lieu', PHONE_WIDTH, SIZE)).toEqual({
      sizeScale: 1,
      maxFontSizeMultiplier: TILE_MAX_FONT_SCALE,
    });
  });

  it('caps the growth so that the longest word still fits on one line', () => {
    const fit = tileLabelFit('Centre communautaire', PHONE_WIDTH, SIZE);
    expect(fit.sizeScale).toBe(1);
    expect(fit.maxFontSizeMultiplier).toBeGreaterThanOrEqual(1);
    expect(fit.maxFontSizeMultiplier).toBeLessThan(TILE_MAX_FONT_SCALE);
    expect(wordEm('communautaire') * SIZE * fit.maxFontSizeMultiplier).toBeLessThanOrEqual(
      PHONE_WIDTH,
    );
  });

  it('shrinks a word that does not fit at all, a little and no more', () => {
    const fit = tileLabelFit('Salle multiconfessionnelle', 135, SIZE);
    expect(fit.maxFontSizeMultiplier).toBe(1);
    expect(fit.sizeScale).toBeLessThan(1);
    expect(fit.sizeScale).toBeGreaterThanOrEqual(TILE_MIN_FONT_SCALE);
    expect(wordEm('multiconfessionnelle') * SIZE * fit.sizeScale).toBeLessThanOrEqual(135 + 1e-9);
    expect(tileLabelFit('Salle multiconfessionnelle', 40, SIZE).sizeScale).toBe(
      TILE_MIN_FONT_SCALE,
    );
  });

  it('keeps every category label of both languages whole on a phone', () => {
    for (const labels of [fr.category, en.category]) {
      for (const label of Object.values(labels)) {
        const fit = tileLabelFit(label, PHONE_WIDTH, SIZE);
        const largest = longestWordEm(label) * SIZE * fit.sizeScale * fit.maxFontSizeMultiplier;
        expect(largest).toBeLessThanOrEqual(PHONE_WIDTH + 1e-9);
        expect(fit.sizeScale).toBeGreaterThanOrEqual(TILE_MIN_FONT_SCALE);
      }
    }
  });
});
