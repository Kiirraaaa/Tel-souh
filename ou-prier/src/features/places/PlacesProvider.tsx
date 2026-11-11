import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { useSettings } from '@/features/settings/SettingsProvider';
import {
  boundsContainBounds,
  boundsDiagonalMeters,
  scaleBounds,
  snapBoundsOutward,
} from '@/lib/geo';

import { DevicePlaceRepository } from './device-repository';
import { mergePlaces } from './logic';
import { OsmPlaceSource } from './osm';
import type { PlaceRepository } from './repository';
import { createSupabasePlaceRepository } from './supabase-repository';
import {
  PlaceError,
  isPlaceError,
  sourceOfPlaceId,
  type Bounds,
  type NewPlaceInput,
  type Place,
  type PlaceErrorCode,
  type ReportReason,
} from './types';

/**
 * The single place where screens get places from. It hides the three sources behind one list:
 * OpenStreetMap (read-only), and either the shared community database or this device's storage
 * for contributed places.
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

type PlacesContextValue = {
  /** `community`: contributions are shared with everyone. `device`: they stay on this phone. */
  mode: 'community' | 'device';
  /** Every known place in the loaded region, both sources merged, before the user's filters. */
  places: Place[];
  region: RegionState;
  /** Loads the places for a map view. Cheap to call often: nearby views are served from memory. */
  loadRegion: (bounds: Bounds) => void;
  /** Loads the last region again, ignoring what is in memory. */
  reload: () => void;
  /** A place already in memory, if any (instant, for the first paint of a detail screen). */
  getCached: (id: string) => Place | undefined;
  /** A place by id from memory or from its source. Resolves with null when it no longer exists. */
  fetchPlace: (id: string) => Promise<Place | null>;
  create: (input: NewPlaceInput) => Promise<Place>;
  update: (id: string, input: NewPlaceInput) => Promise<Place>;
  remove: (id: string) => Promise<void>;
  setConfirmed: (id: string, confirmed: boolean) => Promise<Place>;
  report: (id: string, reason: ReportReason, comment?: string | null) => Promise<void>;
  listMine: () => Promise<Place[]>;
  deleteMyData: () => Promise<void>;
};

const PlacesContext = createContext<PlacesContextValue | null>(null);

/** Views wider than this would return thousands of places and hammer free services. */
const MAX_REGION_DIAGONAL_M = 160_000;
/** Load a bit more than the visible area so that small pans need no new request. */
const REGION_MARGIN = 1.4;
const REGION_FRESH_MS = 5 * 60_000;
/** About 5 km: the precision at which the area being looked at is shared with servers. */
const REGION_GRID_DEG = 0.05;

const IDLE_REGION: RegionState = {
  loading: false,
  tooLarge: false,
  osmStatus: null,
  contributedError: null,
};

export function PlacesProvider({ children }: { children: ReactNode }) {
  const { resolved } = useSettings();
  const language = resolved.lang;

  // Created once: both keep in-memory caches that must survive re-renders.
  const [repository] = useState<PlaceRepository>(
    () => createSupabasePlaceRepository() ?? new DevicePlaceRepository(),
  );
  const [osmSource] = useState(() => new OsmPlaceSource());

  const [osmPlaces, setOsmPlaces] = useState<Place[]>([]);
  const [contributed, setContributed] = useState<Place[]>([]);
  const [region, setRegion] = useState<RegionState>(IDLE_REGION);

  const byId = useRef(new Map<string, Place>());
  const loaded = useRef<{ bounds: Bounds; at: number; language: string } | null>(null);
  const lastRequested = useRef<Bounds | null>(null);
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);

  const remember = useCallback((places: readonly Place[]) => {
    for (const place of places) byId.current.set(place.id, place);
  }, []);

  useEffect(() => () => controller.current?.abort(), []);

  const load = useCallback(
    (view: Bounds, force: boolean) => {
      lastRequested.current = view;

      if (boundsDiagonalMeters(view) > MAX_REGION_DIAGONAL_M) {
        controller.current?.abort();
        generation.current += 1;
        setRegion({ ...IDLE_REGION, tooLarge: true });
        return;
      }

      const previous = loaded.current;
      if (
        !force &&
        previous &&
        previous.language === language &&
        Date.now() - previous.at < REGION_FRESH_MS &&
        boundsContainBounds(previous.bounds, view)
      ) {
        setRegion((current) => (current.tooLarge ? { ...current, tooLarge: false } : current));
        return;
      }

      controller.current?.abort();
      const abort = new AbortController();
      controller.current = abort;
      const mine = ++generation.current;
      const isCurrent = () => generation.current === mine && !abort.signal.aborted;
      // Snapped to a coarse grid: neither OpenStreetMap's servers nor the shared database can
      // work out the viewer's position from the box they are asked for.
      const bounds = snapBoundsOutward(scaleBounds(view, REGION_MARGIN), REGION_GRID_DEG);

      setRegion((current) => ({ ...current, loading: true, tooLarge: false }));

      const osmTask = osmSource
        .listInBounds(bounds, { signal: abort.signal, language })
        .then((result) => {
          if (!isCurrent()) return;
          remember(result.places);
          setOsmPlaces(result.places);
          setRegion((current) => ({ ...current, osmStatus: result.status }));
        })
        .catch(() => {
          if (isCurrent()) setRegion((current) => ({ ...current, osmStatus: 'error' }));
        });

      const contributedTask = repository
        .listInBounds(bounds, { signal: abort.signal })
        .then((places) => {
          if (!isCurrent()) return;
          remember(places);
          setContributed(places);
          setRegion((current) => ({ ...current, contributedError: null }));
        })
        .catch((error: unknown) => {
          if (!isCurrent()) return;
          setRegion((current) => ({
            ...current,
            contributedError: isPlaceError(error) ? error.code : 'unknown',
          }));
        });

      void Promise.all([osmTask, contributedTask]).then(() => {
        if (!isCurrent()) return;
        loaded.current = { bounds, at: Date.now(), language };
        setRegion((current) => ({ ...current, loading: false }));
      });
    },
    [language, osmSource, repository, remember],
  );

  const loadRegion = useCallback((bounds: Bounds) => load(bounds, false), [load]);
  const reload = useCallback(() => {
    if (lastRequested.current) load(lastRequested.current, true);
  }, [load]);

  const getCached = useCallback((id: string) => byId.current.get(id), []);

  const fetchPlace = useCallback(
    async (id: string): Promise<Place | null> => {
      const source = sourceOfPlaceId(id);
      if (source === 'osm') {
        return byId.current.get(id) ?? (await osmSource.getById(id));
      }
      if (source === null) return null;
      const place = await repository.getById(id);
      if (place) {
        byId.current.set(id, place);
        setContributed((current) =>
          current.map((existing) => (existing.id === id ? place : existing)),
        );
      } else {
        byId.current.delete(id);
        setContributed((current) => current.filter((existing) => existing.id !== id));
      }
      return place;
    },
    [osmSource, repository],
  );

  /** Applies a changed place to the in-memory list so every screen updates at once. */
  const upsert = useCallback((place: Place) => {
    byId.current.set(place.id, place);
    setContributed((current) =>
      current.some((existing) => existing.id === place.id)
        ? current.map((existing) => (existing.id === place.id ? place : existing))
        : [place, ...current],
    );
  }, []);

  const drop = useCallback((id: string) => {
    byId.current.delete(id);
    setContributed((current) => current.filter((existing) => existing.id !== id));
  }, []);

  const requireContributed = (id: string) => {
    if (sourceOfPlaceId(id) === 'osm') {
      throw new PlaceError('forbidden', 'OpenStreetMap places are read-only in the app.');
    }
  };

  const create = useCallback(
    async (input: NewPlaceInput) => {
      const place = await repository.create(input);
      upsert(place);
      return place;
    },
    [repository, upsert],
  );

  const update = useCallback(
    async (id: string, input: NewPlaceInput) => {
      requireContributed(id);
      const place = await repository.update(id, input);
      upsert(place);
      return place;
    },
    [repository, upsert],
  );

  const remove = useCallback(
    async (id: string) => {
      requireContributed(id);
      await repository.remove(id);
      drop(id);
    },
    [repository, drop],
  );

  const setConfirmed = useCallback(
    async (id: string, confirmed: boolean) => {
      requireContributed(id);
      const place = await repository.setConfirmed(id, confirmed);
      upsert(place);
      return place;
    },
    [repository, upsert],
  );

  const report = useCallback(
    async (id: string, reason: ReportReason, comment?: string | null) => {
      requireContributed(id);
      await repository.report(id, reason, comment);
      const existing = byId.current.get(id);
      // The reporter stops seeing the place straight away, whatever others decide.
      if (existing) upsert({ ...existing, reportedByMe: true });
    },
    [repository, upsert],
  );

  const listMine = useCallback(async () => {
    const places = await repository.listMine();
    remember(places);
    return places;
  }, [repository, remember]);

  const deleteMyData = useCallback(async () => {
    await repository.deleteMyData();
    await osmSource.clearCache();
    byId.current.clear();
    loaded.current = null;
    setContributed([]);
    setOsmPlaces([]);
    if (lastRequested.current) load(lastRequested.current, true);
  }, [repository, osmSource, load]);

  const places = useMemo(() => mergePlaces(osmPlaces, contributed), [osmPlaces, contributed]);

  const value = useMemo<PlacesContextValue>(
    () => ({
      mode: repository.kind,
      places,
      region,
      loadRegion,
      reload,
      getCached,
      fetchPlace,
      create,
      update,
      remove,
      setConfirmed,
      report,
      listMine,
      deleteMyData,
    }),
    [
      repository,
      places,
      region,
      loadRegion,
      reload,
      getCached,
      fetchPlace,
      create,
      update,
      remove,
      setConfirmed,
      report,
      listMine,
      deleteMyData,
    ],
  );

  return <PlacesContext.Provider value={value}>{children}</PlacesContext.Provider>;
}

export function usePlaces(): PlacesContextValue {
  const value = useContext(PlacesContext);
  if (!value) throw new Error('usePlaces must be used inside <PlacesProvider>');
  return value;
}
