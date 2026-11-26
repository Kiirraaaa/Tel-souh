import { placeCardRows } from './place-card-logic';

const none = { address: null, hours: null, notes: null };

describe('placeCardRows', () => {
  it('gives no row to a place with no address, hours or notes', () => {
    expect(placeCardRows(none)).toEqual([]);
  });

  it('treats blank text as missing', () => {
    expect(placeCardRows({ address: '  ', hours: '\n', notes: '' })).toEqual([]);
  });

  it('shows address, then hours, then notes, trimmed', () => {
    expect(
      placeCardRows({
        notes: ' Sonnez à la porte B. ',
        hours: 'Mo-Su 05:00-22:00',
        address: '1245 Rue Saint-Dominique, Montréal',
      }),
    ).toEqual([
      { kind: 'address', value: '1245 Rue Saint-Dominique, Montréal' },
      { kind: 'hours', value: 'Mo-Su 05:00-22:00' },
      { kind: 'notes', value: 'Sonnez à la porte B.' },
    ]);
  });

  it('keeps only what the place has', () => {
    expect(placeCardRows({ ...none, hours: 'lun-ven 9h-18h' })).toEqual([
      { kind: 'hours', value: 'lun-ven 9h-18h' },
    ]);
    expect(placeCardRows({ ...none, address: 'Rue X', notes: 'Au 2e étage' })).toEqual([
      { kind: 'address', value: 'Rue X' },
      { kind: 'notes', value: 'Au 2e étage' },
    ]);
  });
});
