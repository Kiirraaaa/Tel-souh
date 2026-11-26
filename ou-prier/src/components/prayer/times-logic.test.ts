import { timeRowMark } from './times-logic';

const at = (time: string) => new Date(`2026-11-11T${time}:00-05:00`);
const today = {
  fajr: at('05:23'),
  dhuhr: at('11:39'),
  asr: at('14:05'),
  isha: at('17:53'),
};

describe('timeRowMark', () => {
  const duringDhuhr = {
    current: { name: 'dhuhr' as const, start: today.dhuhr, end: today.asr },
    next: { name: 'asr' as const, start: today.asr },
  };

  it('marks the running prayer "now" and the next one "next"', () => {
    expect(timeRowMark('dhuhr', today.dhuhr, duringDhuhr)).toBe('now');
    expect(timeRowMark('asr', today.asr, duringDhuhr)).toBe('next');
    expect(timeRowMark('fajr', today.fajr, duringDhuhr)).toBeNull();
    expect(timeRowMark('isha', today.isha, duringDhuhr)).toBeNull();
  });

  it('never marks sunrise', () => {
    expect(timeRowMark(null, at('06:48'), duringDhuhr)).toBeNull();
  });

  it('marks the next prayer between sunrise and Dhuhr, when none is running', () => {
    const morning = { current: null, next: { name: 'dhuhr' as const, start: today.dhuhr } };
    expect(timeRowMark('dhuhr', today.dhuhr, morning)).toBe('next');
    expect(timeRowMark('fajr', today.fajr, morning)).toBeNull();
  });

  it("does not mark today's Fajr when the next Fajr is tomorrow's", () => {
    const evening = {
      current: { name: 'isha' as const, start: today.isha, end: new Date('2026-11-12T10:24:00Z') },
      next: { name: 'fajr' as const, start: new Date('2026-11-12T10:24:00Z') },
    };
    expect(timeRowMark('fajr', today.fajr, evening)).toBeNull();
    expect(timeRowMark('isha', today.isha, evening)).toBe('now');
  });

  it('accepts the same time computed a few seconds apart', () => {
    const status = {
      current: null,
      next: { name: 'asr' as const, start: new Date(today.asr.getTime() + 20_000) },
    };
    expect(timeRowMark('asr', today.asr, status)).toBe('next');
  });

  it('gives one mark at most, the running one first', () => {
    const odd = {
      current: { name: 'asr' as const, start: today.asr, end: today.isha },
      next: { name: 'asr' as const, start: today.asr },
    };
    expect(timeRowMark('asr', today.asr, odd)).toBe('now');
  });
});
