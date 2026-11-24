import { IPHONE_TAB_BAR_HEIGHT, tabBottomInset } from './tab-insets';

const iphone = { platform: 'ios', isPad: false, nativeTabs: true };

describe('tabBottomInset', () => {
  it('keeps the inset when it already includes the tab bar', () => {
    // iPhone with a home indicator: 34 + 49.
    expect(tabBottomInset({ ...iphone, insetBottom: 83, windowBottom: 34 })).toBe(83);
    // A taller floating bar (iOS 26): the larger value wins.
    expect(tabBottomInset({ ...iphone, insetBottom: 96, windowBottom: 34 })).toBe(96);
    // iPhone with a home button.
    expect(tabBottomInset({ ...iphone, insetBottom: 49, windowBottom: 0 })).toBe(49);
  });

  it('adds the bar when the inset only covers the home indicator', () => {
    expect(tabBottomInset({ ...iphone, insetBottom: 34, windowBottom: 34 })).toBe(
      34 + IPHONE_TAB_BAR_HEIGHT,
    );
    expect(tabBottomInset({ ...iphone, insetBottom: 0, windowBottom: 0 })).toBe(
      IPHONE_TAB_BAR_HEIGHT,
    );
  });

  it('leaves the inset alone where the bar is not over the screen', () => {
    const base = { insetBottom: 20, windowBottom: 20 };
    expect(tabBottomInset({ ...iphone, isPad: true, ...base })).toBe(20);
    expect(tabBottomInset({ ...iphone, nativeTabs: false, ...base })).toBe(20);
    expect(tabBottomInset({ platform: 'android', isPad: false, nativeTabs: true, ...base })).toBe(
      20,
    );
    expect(tabBottomInset({ platform: 'web', isPad: false, nativeTabs: false, ...base })).toBe(20);
  });

  it('never returns a negative or non-numeric inset', () => {
    expect(tabBottomInset({ ...iphone, insetBottom: Number.NaN, windowBottom: Number.NaN })).toBe(
      IPHONE_TAB_BAR_HEIGHT,
    );
    expect(
      tabBottomInset({
        platform: 'web',
        isPad: false,
        nativeTabs: false,
        insetBottom: -5,
        windowBottom: 0,
      }),
    ).toBe(0);
  });
});
