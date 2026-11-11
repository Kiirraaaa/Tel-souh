#!/usr/bin/env node
/**
 * Copies Leaflet and its clustering plugin from node_modules into one TypeScript module of
 * string constants, so the map page can inline them: the page then loads nothing from a CDN
 * and works the same in a phone's WebView and in a browser iframe.
 *
 * Run with `npm run build:map` after upgrading leaflet or leaflet.markercluster.
 * The output file is committed, so the app builds without running this script.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(require.resolve(file), 'utf8');
const version = (name) => require(`${name}/package.json`).version;

/** Text placed inside <script> must not contain a closing tag or an HTML comment opener. */
function safeForScriptTag(js, name) {
  const safe = js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  if (/<\/script/i.test(safe)) throw new Error(`${name}: could not neutralise </script>`);
  return safe;
}

/** We ship no image files: default marker and layer-control images are never used. */
function safeForStyleTag(css, name) {
  const safe = css
    .replace(/url\(\s*['"]?images\/[^)]*\)/g, 'none')
    // Internet Explorer 8 VML fallback: dead code today, and an url() we do not want.
    .replace(/^\s*behavior:\s*url\(#default#VML\);\s*$/m, '');
  if (/<\/style/i.test(safe)) throw new Error(`${name}: contains </style>`);
  if (/url\(/.test(safe)) throw new Error(`${name}: still references an external file`);
  return safe;
}

const leafletJs = safeForScriptTag(
  read('leaflet/dist/leaflet.js').replace(/\n\/\/# sourceMappingURL=.*$/m, ''),
  'leaflet.js',
);
const leafletCss = safeForStyleTag(read('leaflet/dist/leaflet.css'), 'leaflet.css');
const clusterJs = safeForScriptTag(
  read('leaflet.markercluster/dist/leaflet.markercluster.js').replace(
    /\n\/\/# sourceMappingURL=.*$/m,
    '',
  ),
  'leaflet.markercluster.js',
);
const clusterCss = safeForStyleTag(
  read('leaflet.markercluster/dist/MarkerCluster.css'),
  'MarkerCluster.css',
);

const output = `/* eslint-disable */
// GENERATED FILE — do not edit. Run \`npm run build:map\` to regenerate.
// Leaflet ${version('leaflet')} (BSD-2-Clause) and Leaflet.markercluster ${version('leaflet.markercluster')} (MIT).

export const LEAFLET_VERSION = ${JSON.stringify(version('leaflet'))};
export const CLUSTER_VERSION = ${JSON.stringify(version('leaflet.markercluster'))};

export const LEAFLET_JS: string = ${JSON.stringify(leafletJs)};

export const LEAFLET_CSS: string = ${JSON.stringify(leafletCss)};

export const CLUSTER_JS: string = ${JSON.stringify(clusterJs)};

export const CLUSTER_CSS: string = ${JSON.stringify(clusterCss)};
`;

const target = join(root, 'src/features/map/leaflet-assets.generated.ts');
writeFileSync(target, output);
console.log(`Wrote ${target} (${Math.round(output.length / 1024)} kB)`);
