/**
 * What the browser tests share: a tiny web server for the exported app, fake map tiles, and
 * a minimal test runner that keeps going after a failure and prints a summary.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
};

/**
 * Serves an exported web build on a free local port, answering unknown paths with the app
 * itself (it is a single-page app). Resolves with its address and a function to stop it.
 */
export async function serveBuild(dist) {
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error(`No web build found in ${dist}.`);
  }
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)).replace(
      /^(\.\.[/\\])+/,
      '',
    );
    let file = join(dist, path);
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory())
      file = join(dist, 'index.html');
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://localhost:${server.address().port}`,
    close: () => server.close(),
  };
}

/** A fake street-map tile, so that screenshots look like a map. */
export function tileSvg(url) {
  const [, z, x, y] = /\/(\d+)\/(\d+)\/(\d+)\.png/.exec(url) ?? [];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#EAE6DC"/><path d="M0 64H256M0 192H256M64 0V256M192 0V256" stroke="#fff" stroke-width="10"/><path d="M0 128H256M128 0V256" stroke="#F7D488" stroke-width="14"/><rect x="76" y="76" width="40" height="40" fill="#CDE6C5"/><text x="8" y="250" font-size="10" fill="#B8B2A5" font-family="sans-serif">${z}/${x}/${y}</text></svg>`;
}

/** `check(name, fn)` runs one named check; `expect(condition, message)` fails it. */
export function createRunner() {
  const results = [];
  return {
    async check(name, fn) {
      try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok    ${name}`);
      } catch (error) {
        results.push({ name, ok: false });
        console.log(
          `  FAIL  ${name}\n        ${String(error?.message ?? error)
            .split('\n')
            .slice(0, 3)
            .join('\n        ')}`,
        );
      }
    },
    expect(condition, message) {
      if (!condition) throw new Error(message);
    },
    /** Prints the totals and returns the process exit code. */
    summary() {
      const failed = results.filter((result) => !result.ok);
      console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
      return failed.length === 0 ? 0 : 1;
    },
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
