import { nativeAppearanceFor } from './index';
import {
  LIST_STAGGER_MAX,
  springBounce,
  springConfig,
  springFromDuration,
  springs,
  type SpringName,
} from './motion';

describe('springFromDuration', () => {
  it("matches Apple's worked example (0.5 s, bounce 0.3)", () => {
    expect(springFromDuration(0.5, 0.3)).toEqual({ mass: 1, stiffness: 157.9, damping: 17.6 });
  });

  it('gives the presets of the reference table', () => {
    expect(springFromDuration(0.3)).toEqual(springs.micro);
    expect(springFromDuration(0.5)).toEqual(springs.smooth);
    expect(springFromDuration(0.5, 0.15)).toEqual(springs.snappy);
    expect(springFromDuration(0.45)).toEqual(springs.sheet);
    expect(springFromDuration(0.45, 0.12)).toEqual(springs.sheetFling);
  });
});

describe('springConfig', () => {
  const names = Object.keys(springs) as SpringName[];

  it('keeps every preset under 0.4 bounce', () => {
    for (const name of names) expect(springBounce(springs[name])).toBeLessThan(0.4);
  });

  it('removes all bounce under Reduce Motion, except for tracking', () => {
    for (const name of names) {
      const config = springConfig(name, true) as {
        mass: number;
        stiffness: number;
        damping: number;
      };
      if (name === 'interactive') {
        expect(config.damping).toBe(springs.interactive.damping);
      } else {
        expect(springBounce(config)).toBeLessThanOrEqual(1e-9);
      }
    }
  });

  it('passes the gesture velocity on', () => {
    expect(springConfig('sheetFling', false, -1200)).toMatchObject({ velocity: -1200 });
    expect(springConfig('sheet', false)).not.toHaveProperty('velocity');
  });

  it('staggers a bounded number of rows', () => {
    expect(LIST_STAGGER_MAX).toBeLessThanOrEqual(8);
  });
});

describe('nativeAppearanceFor', () => {
  it('forces the chosen scheme on phones and hands it back to the system for "system"', () => {
    expect(nativeAppearanceFor('dark', 'ios')).toBe('dark');
    expect(nativeAppearanceFor('light', 'android')).toBe('light');
    expect(nativeAppearanceFor('system', 'ios')).toBe('auto');
  });

  it('does nothing on the web', () => {
    expect(nativeAppearanceFor('dark', 'web')).toBeNull();
  });
});
