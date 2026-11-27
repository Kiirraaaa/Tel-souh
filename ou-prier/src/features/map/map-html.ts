import type { LatLng } from '@/lib/geo';

import { CLUSTER_CSS, CLUSTER_JS, LEAFLET_CSS, LEAFLET_JS } from './leaflet-assets.generated';
import { PAGE_SCRIPT, PIN_ART } from './page-script';
import type { MapColors, MapTileConfig } from './types';

export type MapHtmlOptions = {
  initialCenter: LatLng;
  initialZoom: number;
  tiles: MapTileConfig;
  colorScheme: 'light' | 'dark';
  colors: MapColors;
  interactive: boolean;
  pickMode: boolean;
  /** `lang` attribute of the page, for screen readers. */
  lang?: string;
};

/**
 * JSON that can sit inside a <script> element: no sequence in it can close the element or
 * be read as a line terminator by the JavaScript parser.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * The only place images may come from: the tile server. `{s}` sub-domains become a wildcard.
 * Falls back to "any https host" when the template is unusual, so the map still works.
 */
export function tileImageSource(urlTemplate: string): string {
  const match = /^https:\/\/([^/?#]+)/i.exec(urlTemplate.trim());
  if (!match) return 'https:';
  const host = match[1].replace(/\{s\}/g, '*').toLowerCase();
  return /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(host) ? `https://${host}` : 'https:';
}

const PAGE_CSS = `
html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; background: var(--c-background, #F6F5F0); }
body { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
#map { position: absolute; top: 0; right: 0; bottom: 0; left: 0; background: var(--c-background, #F6F5F0); }
.leaflet-container { font: 12px/1.4 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: var(--c-background, #F6F5F0); }
body.dark .leaflet-tile-pane { filter: invert(1) hue-rotate(180deg) brightness(0.92) contrast(0.88) saturate(0.55); }
body.dark .leaflet-control-attribution { background: rgba(22, 32, 29, 0.85); color: #A9BAB4; }
body.dark .leaflet-control-attribution a { color: #9FE5D4; }
body.dark .leaflet-bar a { background: #16201D; color: #EAF2EF; border-bottom-color: #2C3A35; }
.leaflet-control-attribution { font-size: 11px; padding: 2px 6px; border-top-left-radius: 6px; }
.pm { background: none; border: 0; }
.pm svg { display: block; filter: ${PIN_ART.shadow}; transform-origin: ${PIN_ART.transformOrigin}; transition: transform 120ms ease-out; }
.pm-selected svg { transform: scale(${PIN_ART.selectedScale}); animation: pm-grow 360ms cubic-bezier(0.3, 1.45, 0.55, 1) both; }
@keyframes pm-grow { from { transform: scale(1); } to { transform: scale(${PIN_ART.selectedScale}); } }
.leaflet-bottom { transition: bottom 300ms cubic-bezier(0.23, 1, 0.32, 1); }
.pm:focus-visible { outline: 3px solid var(--c-selection, #14231F); outline-offset: 2px; border-radius: 8px; }
.pc { background: none; border: 0; }
.pc div { width: 38px; height: 38px; margin: 3px; border-radius: 19px; background: var(--c-cluster, #0E6B5C); border: 2px solid #fff; box-sizing: border-box; display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); }
.pc span { color: #fff; font-weight: 700; font-size: 13px; }
.pu { background: none; border: 0; }
.pu-dot { position: absolute; left: 3px; top: 3px; width: 16px; height: 16px; border-radius: 8px; box-sizing: border-box; background: var(--c-user, #2563EB); border: 3px solid #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4); }
.pu-pulse { position: absolute; left: 0; top: 0; width: 22px; height: 22px; border-radius: 11px; background: var(--c-user, #2563EB); opacity: 0.35; animation: pu-pulse 2.4s ease-out infinite; }
@keyframes pu-pulse { 0% { transform: scale(0.8); opacity: 0.45; } 100% { transform: scale(2.4); opacity: 0; } }
#pick { display: none; position: absolute; left: 50%; top: 50%; width: 44px; height: 48px; margin: -46px 0 0 -22px; z-index: 1000; pointer-events: none; filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.4)); }
@media (pointer: coarse) { .leaflet-control-zoom { display: none; } }
@media (prefers-reduced-motion: reduce) { .pu-pulse { animation: none; opacity: 0.2; } .pm svg, .pm-selected svg { transition: none; animation: none; } .leaflet-bottom { transition: none; } }
`;

const PICK_PIN = `<svg viewBox="0 0 44 48" width="44" height="48" aria-hidden="true"><path d="M22 46C22 46 8.5 30 8.5 18a13.5 13.5 0 1 1 27 0C35.5 30 22 46 22 46z" fill="#B42318" stroke="#fff" stroke-width="2"/><circle cx="22" cy="18" r="5" fill="#fff"/></svg>`;

/**
 * Builds the complete, self-contained map page. Nothing is loaded from the network except
 * map tiles: Leaflet is inlined and the Content-Security-Policy forbids every other request
 * (no external script, no font, no fetch/XHR, images from the tile server only).
 */
export function buildMapHtml(options: MapHtmlOptions): string {
  const lang = /^[a-z]{2}$/.test(options.lang ?? '') ? options.lang : 'fr';
  const config = {
    initialCenter: options.initialCenter,
    initialZoom: options.initialZoom,
    tiles: options.tiles,
    colorScheme: options.colorScheme,
    colors: options.colors,
    interactive: options.interactive,
    pickMode: options.pickMode,
  };

  return [
    '<!DOCTYPE html>',
    `<html lang="${lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${tileImageSource(options.tiles.urlTemplate)} data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`,
    '<meta name="referrer" content="strict-origin-when-cross-origin">',
    '<title>Carte</title>',
    `<style>${LEAFLET_CSS}\n${CLUSTER_CSS}\n${PAGE_CSS}</style>`,
    '</head>',
    '<body class="light">',
    '<div id="map"></div>',
    `<div id="pick">${PICK_PIN}</div>`,
    `<script>${LEAFLET_JS}</script>`,
    `<script>${CLUSTER_JS}</script>`,
    `<script>window.__OU_PRIER_CONFIG__ = ${jsonForScript(config)};</script>`,
    `<script>${PAGE_SCRIPT}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}
