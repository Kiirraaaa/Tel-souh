import type { MapTileConfig } from './types';

/**
 * Where the base map images come from.
 *
 * Default: the OpenStreetMap community tile server. It needs no key, which makes the app work
 * out of the box, but it is a donated service meant for light use: fine for development and
 * a small private beta, NOT for a published app. Before publishing, point these variables to
 * a tile provider (many have a free tier with an API key) — see the README.
 *
 * Expo inlines `process.env.EXPO_PUBLIC_*` only when written with static property access.
 */
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

export function getDefaultTiles(): MapTileConfig {
  const url = process.env.EXPO_PUBLIC_TILE_URL?.trim();
  if (!url || !/^https:\/\//i.test(url)) {
    return {
      urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: OSM_ATTRIBUTION,
      maxZoom: 19,
    };
  }

  const maxZoom = Number(process.env.EXPO_PUBLIC_TILE_MAX_ZOOM);
  const subdomains = process.env.EXPO_PUBLIC_TILE_SUBDOMAINS?.trim();
  const custom: MapTileConfig = {
    urlTemplate: url,
    // Every OpenStreetMap-based provider requires the OSM credit, so it is the safe default.
    attribution: process.env.EXPO_PUBLIC_TILE_ATTRIBUTION?.trim() || OSM_ATTRIBUTION,
    maxZoom: Number.isFinite(maxZoom) && maxZoom >= 10 && maxZoom <= 22 ? maxZoom : 19,
  };
  if (subdomains && /^[a-z0-9]+$/i.test(subdomains)) custom.subdomains = subdomains;
  return custom;
}
