import { GeocodeError, clearGeocodeCache, searchLocations } from './geocode';

const photon = (features: unknown[]) => ({
  ok: true,
  json: async () => ({ type: 'FeatureCollection', features }),
});

const feature = (
  properties: Record<string, unknown>,
  coordinates: unknown = [-73.5674, 45.5019],
) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates },
  properties,
});

function fakeFetch(response: unknown) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

beforeEach(() => clearGeocodeCache());

describe('searchLocations', () => {
  it('does not call the service for very short queries', async () => {
    const { impl, calls } = fakeFetch(photon([]));
    expect(await searchLocations(' mo ', { lang: 'fr', fetchImpl: impl })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('maps Photon features to titles, subtitles and coordinates', async () => {
    const { impl, calls } = fakeFetch(
      photon([
        feature({ name: 'Montréal', state: 'Québec', country: 'Canada' }),
        feature({
          street: 'Rue Sainte-Catherine',
          housenumber: '1200',
          city: 'Montréal',
          country: 'Canada',
        }),
      ]),
    );
    const results = await searchLocations('montr', { lang: 'fr', fetchImpl: impl });
    expect(results).toEqual([
      { lat: 45.5019, lng: -73.5674, title: 'Montréal', subtitle: 'Québec, Canada' },
      {
        lat: 45.5019,
        lng: -73.5674,
        title: '1200 Rue Sainte-Catherine',
        subtitle: 'Montréal, Canada',
      },
    ]);
    expect(calls[0].url).toContain('q=montr');
    expect(calls[0].url).toContain('lang=fr');
    // The user's position must never be sent as a hint.
    expect(calls[0].url).not.toMatch(/[?&](lat|lon)=/);
  });

  it('encodes the query', async () => {
    const { impl, calls } = fakeFetch(photon([]));
    await searchLocations('côte des neiges & co', { lang: 'en', fetchImpl: impl });
    expect(calls[0].url).toContain('q=c%C3%B4te%20des%20neiges%20%26%20co');
  });

  it('skips unusable features and duplicates', async () => {
    const { impl } = fakeFetch(
      photon(
        [
          feature({ name: 'Paris', country: 'France' }, [2.35, 48.85]),
          feature({ name: 'Paris', country: 'France' }, [2.36, 48.86]),
          feature({ name: 'Nulle part' }, ['x', 'y']),
          feature({ name: 'Hors limites' }, [10, 123]),
          feature({}),
          { properties: { name: 'Sans géométrie' } },
          null as unknown as object,
        ].filter(Boolean),
      ),
    );
    const results = await searchLocations('paris', { lang: 'fr', fetchImpl: impl });
    expect(results).toHaveLength(1);
    expect(results![0].title).toBe('Paris');
  });

  it('caches answers per language', async () => {
    const { impl, calls } = fakeFetch(photon([feature({ name: 'Lyon' })]));
    await searchLocations('Lyon', { lang: 'fr', fetchImpl: impl });
    await searchLocations('  lyon ', { lang: 'fr', fetchImpl: impl });
    expect(calls).toHaveLength(1);
    await searchLocations('lyon', { lang: 'en', fetchImpl: impl });
    expect(calls).toHaveLength(2);
  });

  it('rejects with GeocodeError on HTTP or network failure', async () => {
    await expect(
      searchLocations('lille', {
        lang: 'fr',
        fetchImpl: fakeFetch({ ok: false, status: 503 }).impl,
      }),
    ).rejects.toBeInstanceOf(GeocodeError);
    await expect(
      searchLocations('lille', {
        lang: 'fr',
        fetchImpl: fakeFetch(new TypeError('Network request failed')).impl,
      }),
    ).rejects.toBeInstanceOf(GeocodeError);
  });

  it('tolerates an unexpected response body', async () => {
    const { impl } = fakeFetch({ ok: true, json: async () => ({ unexpected: true }) });
    expect(await searchLocations('nantes', { lang: 'fr', fetchImpl: impl })).toEqual([]);
  });

  it('resolves with null when the caller aborts', async () => {
    const controller = new AbortController();
    const impl = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const pending = searchLocations('toulouse', {
      lang: 'fr',
      fetchImpl: impl,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).resolves.toBeNull();
  });
});
