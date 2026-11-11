import { Platform } from 'react-native';

import { USER_AGENT } from '@/lib/config';
import type { Bounds } from '@/lib/geo';

import { PlaceError } from '../types';

/**
 * Client for the Overpass API, the free query service of the OpenStreetMap community.
 *
 * These servers are run by volunteers and are at capacity, so this client is deliberately
 * polite: small bounded queries, one endpoint at a time, no automatic retry on the same
 * server, a cool-down after any bad or slow answer, and an identifying User-Agent on native (the main
 * instance answers HTTP 406 to anonymous library clients). Results are cached for days by
 * the caller (`source.ts`), so a typical user triggers a handful of requests per week.
 */

/** Tried in order. The first allows app use without registration; the second is the reference instance. */
export const OVERPASS_ENDPOINTS: readonly string[] = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

const ATTEMPT_TIMEOUT_MS = 20_000;
/** How long a server that answered badly, or too slowly, is left alone. */
const COOL_DOWN_MS = 10 * 60_000;
/**
 * How long to wait after a request that got no answer at all. That says nothing about the
 * server — the phone was most likely offline — so "retry" must work as soon as the network is
 * back; the short pause only prevents hammering.
 */
const UNREACHABLE_PAUSE_MS = 10_000;
/** A mirror whose data is older than this is skipped if another endpoint can answer. */
const MAX_DATA_AGE_MS = 14 * 86_400_000;

const coord = (value: number) => value.toFixed(5);

/**
 * Muslim places of worship (mosques, musallas) and multi-faith rooms inside the box.
 * `religion` may be a semicolon list ("christian;muslim"), hence the regular expression.
 * The box must not cross the antimeridian (the caller splits such views).
 */
export function buildOverpassQuery(bounds: Bounds): string {
  const box = [bounds.south, bounds.west, bounds.north, bounds.east].map(coord).join(',');
  return [
    `[out:json][timeout:25][maxsize:33554432][bbox:${box}];`,
    'nwr["amenity"="place_of_worship"]["religion"~"(^|;) *(muslim|multifaith) *(;|$)"];',
    'out center qt 2000;',
  ].join('\n');
}

export type OverpassElement = {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
};

export type FetchOverpassOptions = {
  endpoints?: readonly string[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Injectable clock, for tests. */
  now?: () => number;
};

/** Endpoint → time before which it must not be called again. Module-level: shared by all callers. */
const coolDownUntil = new Map<string, number>();

/** Test helper. */
export function resetOverpassCoolDowns(): void {
  coolDownUntil.clear();
}

type Attempt =
  | { ok: true; elements: OverpassElement[]; dataAgeMs: number | null }
  | { ok: false; reason: 'network' | 'timeout' | 'rate_limited' | 'unavailable' };

async function attempt(
  endpoint: string,
  query: string,
  options: FetchOverpassOptions,
  now: number,
): Promise<Attempt> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? ATTEMPT_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);

  try {
    // A form-encoded POST with only these headers is a "simple" cross-origin request in
    // browsers: no preflight, which some Overpass instances do not answer.
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json',
    };
    if (Platform.OS !== 'web') headers['User-Agent'] = USER_AGENT;

    const response = await (options.fetchImpl ?? fetch)(endpoint, {
      method: 'POST',
      headers,
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    if (response.status === 429) return { ok: false, reason: 'rate_limited' };
    if (!response.ok) return { ok: false, reason: 'unavailable' };

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      // An answer that is not JSON (an error page) — unless it was cut short by our timer.
      return { ok: false, reason: timedOut ? 'timeout' : 'unavailable' };
    }
    if (typeof body !== 'object' || body === null) return { ok: false, reason: 'unavailable' };
    const { elements, remark, osm3s } = body as {
      elements?: unknown;
      remark?: unknown;
      osm3s?: { timestamp_osm_base?: unknown };
    };
    // Timeouts and out-of-memory errors come back as HTTP 200 with a "remark".
    if (typeof remark === 'string' && remark.trim()) return { ok: false, reason: 'unavailable' };
    if (!Array.isArray(elements)) return { ok: false, reason: 'unavailable' };

    const base =
      typeof osm3s?.timestamp_osm_base === 'string'
        ? Date.parse(osm3s.timestamp_osm_base)
        : Number.NaN;
    return {
      ok: true,
      elements: elements as OverpassElement[],
      dataAgeMs: Number.isNaN(base) ? null : now - base,
    };
  } catch {
    // No answer: the server was too slow for our timer, or could not be reached at all.
    return { ok: false, reason: timedOut ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Runs the query on the first endpoint able to answer and resolves with its raw elements
 * (untrusted: `parse.ts` validates each one). Rejects with a `PlaceError`:
 * `network` when nothing could be reached, `rate_limited` when every endpoint refused for
 * load reasons, `unavailable` otherwise (including when every endpoint is cooling down).
 */
export async function fetchOverpass(
  query: string,
  options: FetchOverpassOptions = {},
): Promise<OverpassElement[]> {
  const clock = options.now ?? Date.now;
  const endpoints = options.endpoints ?? OVERPASS_ENDPOINTS;
  const reasons: Exclude<Attempt, { ok: true }>['reason'][] = [];
  let outdated: OverpassElement[] | null = null;

  for (const endpoint of endpoints) {
    if (options.signal?.aborted) throw new PlaceError('network', 'Request cancelled.');
    const now = clock();
    if ((coolDownUntil.get(endpoint) ?? 0) > now) continue;

    const result = await attempt(endpoint, query, options, now);
    if (options.signal?.aborted) throw new PlaceError('network', 'Request cancelled.');

    if (!result.ok) {
      const pause = result.reason === 'network' ? UNREACHABLE_PAUSE_MS : COOL_DOWN_MS;
      coolDownUntil.set(endpoint, clock() + pause);
      reasons.push(result.reason === 'timeout' ? 'network' : result.reason);
      continue;
    }
    if (result.dataAgeMs !== null && result.dataAgeMs > MAX_DATA_AGE_MS) {
      // A lagging mirror: keep its answer as a last resort and ask the next endpoint.
      outdated ??= result.elements;
      continue;
    }
    return result.elements;
  }

  if (outdated) return outdated;
  if (reasons.length > 0 && reasons.every((reason) => reason === 'rate_limited')) {
    throw new PlaceError('rate_limited', 'OpenStreetMap servers are busy.');
  }
  if (reasons.length > 0 && reasons.every((reason) => reason === 'network')) {
    throw new PlaceError('network', 'OpenStreetMap servers could not be reached.');
  }
  throw new PlaceError('unavailable', 'OpenStreetMap servers are unavailable.');
}
