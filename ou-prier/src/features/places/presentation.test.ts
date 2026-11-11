import { shareLinkFor } from './presentation';

const SITE = 'https://ouprier.example';
const at = { lat: 45.50191, lng: -73.56744, hidden: false };

describe('shareLinkFor', () => {
  it('sends a place of the shared database to the app, where anyone can open it', () => {
    expect(
      shareLinkFor(
        { id: 'c:11111111-1111-4111-8111-111111111111', source: 'community', ...at },
        SITE,
      ),
    ).toBe('https://ouprier.example/place/c%3A11111111-1111-4111-8111-111111111111');
  });

  it('sends a public map for places only this device knows', () => {
    const map =
      'https://www.openstreetmap.org/?mlat=45.50191&mlon=-73.56744#map=18/45.50191/-73.56744';
    // A mosque from OpenStreetMap: the recipient's app would look for it in its own cache.
    expect(shareLinkFor({ id: 'osm:node/1', source: 'osm', ...at }, SITE)).toBe(map);
    // A place kept on this phone.
    expect(shareLinkFor({ id: 'd:abc', source: 'device', ...at }, SITE)).toBe(map);
    // A shared place that was taken off the map: nobody else can open it.
    expect(
      shareLinkFor(
        { id: 'c:11111111-1111-4111-8111-111111111111', source: 'community', ...at, hidden: true },
        SITE,
      ),
    ).toBe(map);
  });

  it('sends a public map when the app has no website', () => {
    expect(
      shareLinkFor(
        { id: 'c:11111111-1111-4111-8111-111111111111', source: 'community', ...at },
        '',
      ),
    ).toContain('https://www.openstreetmap.org/?mlat=45.50191');
  });
});
