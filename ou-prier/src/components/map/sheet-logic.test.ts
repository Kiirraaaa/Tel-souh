import {
  COLLAPSED,
  FULL,
  HALF,
  MAX_DIM,
  adjustIndex,
  controlsOffset,
  controlsVisibility,
  dimOpacity,
  isWideLayout,
  mapInsetFor,
  nearestIndex,
  nextIndex,
  projectedDistance,
  rubberBand,
  sheetHeights,
  snapIndex,
  springNameFor,
  type SheetHeights,
} from './sheet-logic';

/** iPhone 15: 852 pt tall, 59 pt status bar, tab bar + home indicator ≈ 83 pt. */
const IPHONE = sheetHeights({ screenHeight: 852, topInset: 59, bottomInset: 83 });
/** The browser tests: a 390×844 window whose tab bar takes 49 pt of its own. */
const WEB = sheetHeights({ screenHeight: 795, topInset: 0, bottomInset: 0 });

describe('sheetHeights', () => {
  it('collapsed shows the grabber and the search field above the bottom inset', () => {
    expect(IPHONE[COLLAPSED]).toBe(22 + 44 + 12 + 83);
    expect(WEB[COLLAPSED]).toBe(78);
  });

  it('half is about 45 % of the screen, never below 300 pt', () => {
    expect(IPHONE[HALF]).toBe(Math.round(852 * 0.45));
    expect(WEB[HALF]).toBe(Math.round(795 * 0.45));
    expect(sheetHeights({ screenHeight: 600, topInset: 20, bottomInset: 0 })[HALF]).toBe(300);
  });

  it('full stops 12 pt under the top inset', () => {
    expect(IPHONE[FULL]).toBe(852 - 59 - 12);
    expect(WEB[FULL]).toBe(795 - 12);
  });

  it('always increases strictly, even in a tiny window', () => {
    for (const screenHeight of [80, 200, 320, 480, 1400]) {
      const [c, h, f] = sheetHeights({ screenHeight, topInset: 47, bottomInset: 34 });
      expect(c).toBeLessThan(h);
      expect(h).toBeLessThan(f);
    }
  });

  it('ignores negative insets', () => {
    expect(sheetHeights({ screenHeight: 795, topInset: -5, bottomInset: -9 })).toEqual(WEB);
  });
});

describe('isWideLayout', () => {
  it('uses the side panel from 900 pt', () => {
    expect(isWideLayout(899)).toBe(false);
    expect(isWideLayout(900)).toBe(true);
    expect(isWideLayout(1440)).toBe(true);
  });
});

describe('where a drag ends', () => {
  const heights: SheetHeights = [100, 400, 800];

  it('projects like a scroll view: about 748 pt at 1500 pt/s', () => {
    expect(projectedDistance(1500)).toBeCloseTo(748.5, 0);
    expect(projectedDistance(0)).toBe(0);
    expect(projectedDistance(-1000)).toBeCloseTo(-499, 0);
  });

  it('a slow release settles on the nearest detent', () => {
    expect(snapIndex(heights, 230, 0)).toBe(COLLAPSED);
    expect(snapIndex(heights, 260, 0)).toBe(HALF);
    expect(snapIndex(heights, 590, 20)).toBe(HALF);
    expect(snapIndex(heights, 610, -20)).toBe(FULL);
  });

  it('a flick goes on to the next detent in its direction', () => {
    // Just above half, thrown down: collapsed. Just below half, thrown up: full.
    expect(snapIndex(heights, 420, 900)).toBe(COLLAPSED);
    expect(snapIndex(heights, 380, -900)).toBe(FULL);
    // A small nudge does not change detent.
    expect(snapIndex(heights, 405, 150)).toBe(HALF);
  });

  it('a hard throw from the top reaches the bottom, and the other way round', () => {
    expect(snapIndex(heights, 800, 2000)).toBe(COLLAPSED);
    expect(snapIndex(heights, 100, -2000)).toBe(FULL);
  });

  it('nearestIndex prefers the lower detent on an exact tie', () => {
    expect(nearestIndex(heights, 250)).toBe(COLLAPSED);
  });

  it('bounces a little only on a fling', () => {
    expect(springNameFor(0)).toBe('sheet');
    expect(springNameFor(499)).toBe('sheet');
    expect(springNameFor(-501)).toBe('sheetFling');
    expect(springNameFor(1200)).toBe('sheetFling');
  });
});

describe('rubberBand', () => {
  it('follows the finger one for one between the ends', () => {
    expect(rubberBand(100, 100, 800)).toBe(100);
    expect(rubberBand(450, 100, 800)).toBe(450);
    expect(rubberBand(800, 100, 800)).toBe(800);
  });

  it('resists more and more past the ends, and never reaches the finger', () => {
    const a = rubberBand(850, 100, 800) - 800;
    const b = rubberBand(900, 100, 800) - 800;
    const c = rubberBand(2000, 100, 800) - 800;
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(50);
    expect(b - a).toBeLessThan(a); // each extra point of drag moves the sheet less
    expect(c).toBeLessThan(120); // bounded by L
    expect(rubberBand(40, 100, 800)).toBeGreaterThan(40);
    expect(rubberBand(40, 100, 800)).toBeLessThan(100);
  });
});

describe('grabber', () => {
  it('a tap cycles collapsed → half → full → collapsed', () => {
    expect(nextIndex(COLLAPSED)).toBe(HALF);
    expect(nextIndex(HALF)).toBe(FULL);
    expect(nextIndex(FULL)).toBe(COLLAPSED);
  });

  it('screen-reader actions step without wrapping', () => {
    expect(adjustIndex(HALF, 'increment')).toBe(FULL);
    expect(adjustIndex(FULL, 'increment')).toBe(FULL);
    expect(adjustIndex(HALF, 'decrement')).toBe(COLLAPSED);
    expect(adjustIndex(COLLAPSED, 'decrement')).toBe(COLLAPSED);
  });
});

describe('what the map is told', () => {
  it('is the settled detent, keeping half while the sheet is full', () => {
    expect(mapInsetFor(WEB, COLLAPSED)).toBe(WEB[COLLAPSED]);
    expect(mapInsetFor(WEB, HALF)).toBe(WEB[HALF]);
    expect(mapInsetFor(WEB, FULL)).toBe(WEB[HALF]);
  });

  it('dims the map only between half and full', () => {
    const heights: SheetHeights = [100, 400, 800];
    expect(dimOpacity(100, heights)).toBe(0);
    expect(dimOpacity(400, heights)).toBe(0);
    expect(dimOpacity(600, heights)).toBeCloseTo(MAX_DIM / 2);
    expect(dimOpacity(800, heights)).toBeCloseTo(MAX_DIM);
    expect(dimOpacity(900, heights)).toBeCloseTo(MAX_DIM);
  });
});

describe('floating buttons', () => {
  const heights: SheetHeights = [100, 400, 800];

  it('stay where they are when the sheet does not reach them', () => {
    // Screen 844 tall: at half the sheet starts at 444, the buttons end at 220.
    expect(controlsOffset(400, heights, 844, 220, 12, 200)).toBe(0);
    expect(controlsOffset(100, heights, 844, 220, 12, 200)).toBe(0);
  });

  it('move up just enough on a short screen, but only as far as half height takes them', () => {
    // Screen 560 tall: at half the sheet starts at 160; the buttons end at 220.
    expect(controlsOffset(400, heights, 560, 220, 12, 200)).toBe(-72);
    // Past half they do not follow any more (they fade out instead).
    expect(controlsOffset(700, heights, 560, 220, 12, 200)).toBe(-72);
    // Never above the top of the screen.
    expect(controlsOffset(400, heights, 560, 220, 12, 30)).toBe(-30);
  });

  it('fade out between half and full', () => {
    expect(controlsVisibility(100, heights)).toBe(1);
    expect(controlsVisibility(400, heights)).toBe(1);
    expect(controlsVisibility(520, heights)).toBeCloseTo(0.5);
    expect(controlsVisibility(640, heights)).toBe(0);
    expect(controlsVisibility(800, heights)).toBe(0);
  });
});
