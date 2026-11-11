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

import { DevicePlaceRepository } from './device-repository';
import { mergePlaces } from './logic';
import { OsmPlaceSource } from './osm';
import { IDLE_REGION, RegionLoader, type RegionState } from './region-loader';
import type { PlaceRepository } from './repository';
import { createSupabasePlaceRepository } from './supabase-repository';
import {
  PlaceError,
  sourceOfPlaceId,
  type Bounds,
  type NewPlaceInput,
  type Place,
  type ReportReason,
} from './types';

export type { OsmLayerStatus, RegionState } from './region-loader';

/**
 * The single place where screens get places from. It hides the three sources behind one list:
 * OpenStreetMap (read-only), and either the shared community database or this device's storage
 * for contributed places.
 */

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

  const remember = useCallback((places: readonly Place[]) => {
    for (const place of places) byId.current.set(place.id, place);
  }, []);

  // Created once, like the sources: it remembers what is loaded and which answers to ignore.
  const [loader] = useState(
    () =>
      new RegionLoader({
        listOsm: (bounds, options) => osmSource.listInBounds(bounds, options),
        listContributed: (bounds, options) => repository.listInBounds(bounds, options),
      }),
  );
  useEffect(() => {
    loader.listen({
      osm: (places) => {
        remember(places);
        setOsmPlaces(places);
      },
      contributed: (places) => {
        remember(places);
        setContributed(places);
      },
      region: setRegion,
    });
    return () => loader.cancel();
  }, [loader, remember]);

  const loadRegion = useCallback(
    (bounds: Bounds) => loader.load(bounds, language),
    [loader, language],
  );
  const reload = useCallback(() => loader.reload(language), [loader, language]);

  // Names of OpenStreetMap places exist in several languages: show them again in the new one.
  const shownLanguage = useRef(language);
  useEffect(() => {
    if (shownLanguage.current === language) return;
    shownLanguage.current = language;
    loader.reload(language);
  }, [loader, language]);

  const getCached = useCallback((id: string) => byId.current.get(id), []);

  const fetchPlace = useCallback(
    async (id: string): Promise<Place | null> => {
      const source = sourceOfPlaceId(id);
      if (source === 'osm') {
        return byId.current.get(id) ?? (await osmSource.getById(id, language));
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
    [osmSource, repository, language],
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
    loader.reset();
    setContributed([]);
    setOsmPlaces([]);
    loader.reload(language);
  }, [repository, osmSource, loader, language]);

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
