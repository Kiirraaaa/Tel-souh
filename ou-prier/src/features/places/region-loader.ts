import {
  boundsContainBounds,
  boundsDiagonalMeters,
  scaleBounds,
  snapBoundsOutward,
  type Bounds,
} from '@/lib/geo';

import { isViewTooLarge, type OsmResult } from './osm/source';
import { isPlaceError, type Place, type PlaceErrorCode } from './types';

/**
 * Decides when the places of a map view must be fetched, from which box, and what to do with
 * answers that arrive late. Plain code without React, so that the races between map moves can
 * be tested; `PlacesProvider` only passes its results on to the screens.
 */

/** What happened to the OpenStreetMap layer on the last load. */
export type OsmLayerStatus = 'fresh' | 'stale' | 'partial' | 'too_large' | 'error';

export type RegionState = {
  /** True while either source is still loading the region. */
  loading: boolean;
  /** The view is too wide to load places: the UI asks the user to zoom in. */
  tooLarge: boolean;
  osmStatus: OsmLayerStatus | null;
  /** Why contributed places could not be loaded, if they could not. */
  contributedError: PlaceErrorCode | null;
};

export const IDLE_REGION: RegionState = {
  loading: false,
  tooLarge: false,
  osmStatus: null,
  contributedError: null,
};

/** Views wider than this would return thousands of places and hammer free services. */
const MAX_REGION_DIAGONAL_M = 160_000;
/** Load a bit more than the visible area so that small pans need no new request. */
export const REGION_MARGIN = 1.4;
const REGION_FRESH_MS = 5 * 60_000;
/** About 5 km: the precision at which the area being looked at is shared with servers. */
export const REGION_GRID_DEG = 0.05;

export type RegionSources = {
  listOsm: (
    bounds: Bounds,
    options: { signal: AbortSignal; language: string },
  ) => Promise<OsmResult>;
  listContributed: (bounds: Bounds, options: { signal: AbortSignal }) => Promise<Place[]>;
};

export type RegionListener = {
  osm: (places: Place[]) => void;
  contributed: (places: Place[]) => void;
  region: (update: (current: RegionState) => RegionState) => void;
};

/** The box asked of the servers for a view: wider than the view, and on a coarse grid. */
export function requestBoundsFor(view: Bounds): Bounds {
  // Snapped to a coarse grid: neither OpenStreetMap's servers nor the shared database can
  // work out the viewer's position from the box they are asked for.
  return snapBoundsOutward(scaleBounds(view, REGION_MARGIN), REGION_GRID_DEG);
}

export class RegionLoader {
  /**
   * The box whose places are on screen, complete. Cleared as soon as another load starts —
   * its answers replace what is shown piece by piece — and set again only by a load that
   * finished without any failure.
   */
  private loaded: { bounds: Bounds; at: number; language: string } | null = null;
  private lastView: Bounds | null = null;
  private controller: AbortController | null = null;
  private generation = 0;

  private listener: RegionListener = { osm: () => {}, contributed: () => {}, region: () => {} };

  constructor(
    private readonly sources: RegionSources,
    private readonly now: () => number = Date.now,
  ) {}

  /** Sets who receives the results (one listener: the provider). */
  listen(listener: RegionListener): void {
    this.listener = listener;
  }

  /** Loads the places for a map view. Cheap to call often: nearby views need no request. */
  load(view: Bounds, language: string, force = false): void {
    this.lastView = view;
    const bounds = requestBoundsFor(view);

    if (boundsDiagonalMeters(view) > MAX_REGION_DIAGONAL_M || isViewTooLarge(bounds)) {
      this.cancel();
      this.listener.region(() => ({ ...IDLE_REGION, tooLarge: true }));
      return;
    }

    const previous = this.loaded;
    if (
      !force &&
      previous &&
      previous.language === language &&
      this.now() - previous.at < REGION_FRESH_MS &&
      boundsContainBounds(previous.bounds, view)
    ) {
      // (Nothing can be on its way here: starting a load clears `loaded`.)
      this.listener.region((current) =>
        current.tooLarge ? { ...current, tooLarge: false } : current,
      );
      return;
    }

    this.cancel();
    const abort = new AbortController();
    this.controller = abort;
    const mine = this.generation;
    const isCurrent = () => this.generation === mine && !abort.signal.aborted;
    this.loaded = null;
    this.listener.region((current) => ({ ...current, loading: true, tooLarge: false }));

    /** False as soon as one source failed, even partly: such an answer is never reused. */
    let complete = true;

    const osmTask = this.sources
      .listOsm(bounds, { signal: abort.signal, language })
      .then((result) => {
        if (!isCurrent()) return;
        if (result.status !== 'fresh' && result.status !== 'stale') complete = false;
        this.listener.osm(result.places);
        this.listener.region((current) => ({
          ...current,
          osmStatus: result.status,
          tooLarge: result.status === 'too_large',
        }));
      })
      .catch(() => {
        if (!isCurrent()) return;
        complete = false;
        this.listener.region((current) => ({ ...current, osmStatus: 'error' }));
      });

    const contributedTask = this.sources
      .listContributed(bounds, { signal: abort.signal })
      .then((places) => {
        if (!isCurrent()) return;
        this.listener.contributed(places);
        this.listener.region((current) => ({ ...current, contributedError: null }));
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        complete = false;
        this.listener.region((current) => ({
          ...current,
          contributedError: isPlaceError(error) ? error.code : 'unknown',
        }));
      });

    void Promise.all([osmTask, contributedTask]).then(() => {
      if (!isCurrent()) return;
      // After a failure, moving the map or asking again must really try again.
      if (complete) this.loaded = { bounds, at: this.now(), language };
      this.listener.region((current) => ({ ...current, loading: false }));
    });
  }

  /** Loads the last view again, ignoring what is in memory. */
  reload(language: string): void {
    if (this.lastView) this.load(this.lastView, language, true);
  }

  /** Forgets what was loaded (the places on screen were just cleared). */
  reset(): void {
    this.cancel();
    this.loaded = null;
  }

  /** Stops caring about answers still on their way. */
  cancel(): void {
    this.controller?.abort();
    this.controller = null;
    this.generation += 1;
  }
}
