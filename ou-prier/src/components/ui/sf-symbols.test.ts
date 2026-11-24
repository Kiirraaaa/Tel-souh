import glyphs from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json';

import { AMENITY_ICONS, CATEGORY_ICONS, TRUST_ICONS } from '@/features/places/presentation';

import { SF_SYMBOL_FOR } from './sf-symbols';

// Node's file system, typed by hand (the project has no Node typings; tests run in Node).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readdirSync, readFileSync, statSync } = require('fs') as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
  statSync(path: string): { isDirectory(): boolean };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { join, relative } = require('path') as {
  join(...parts: string[]): string;
  relative(from: string, to: string): string;
};

// Jest runs from the project root.
const SRC = join(process.cwd(), 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Icon names written in the code: `icon="…"`, `name="…"` on an Icon, `icon: '…'`, ternaries on icon lines. */
function iconNamesInSource(): Map<string, string> {
  const found = new Map<string, string>();
  const add = (name: string, file: string) => {
    if (name in glyphs && !found.has(name)) found.set(name, relative(SRC, file));
  };
  for (const file of sourceFiles(SRC)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (/Screen|Tabs|Trigger/.test(line)) continue; // route names, not icons
      for (const m of line.matchAll(/\b(?:icon|name)=\{?\s*['"]([a-z0-9-]+)['"]/g)) add(m[1], file);
      for (const m of line.matchAll(/\bicon:\s*['"]([a-z0-9-]+)['"]/g)) add(m[1], file);
      if (/icon|Icon/.test(line)) {
        for (const m of line.matchAll(/\?\s*['"]([a-z0-9-]+)['"]\s*:\s*['"]([a-z0-9-]+)['"]/g)) {
          add(m[1], file);
          add(m[2], file);
        }
      }
    }
  }
  return found;
}

describe('SF Symbols table', () => {
  it('lists every icon of the place presentation maps', () => {
    const used = [
      ...Object.values(CATEGORY_ICONS),
      ...Object.values(AMENITY_ICONS),
      ...Object.values(TRUST_ICONS),
    ];
    const missing = used.filter((name) => !(name in SF_SYMBOL_FOR));
    expect(missing).toEqual([]);
  });

  it('lists every icon named in the code', () => {
    const missing = [...iconNamesInSource()].filter(([name]) => !(name in SF_SYMBOL_FOR));
    expect(missing).toEqual([]);
  });

  it('only lists real MaterialCommunityIcons names', () => {
    expect(Object.keys(SF_SYMBOL_FOR).filter((name) => !(name in glyphs))).toEqual([]);
  });
});
