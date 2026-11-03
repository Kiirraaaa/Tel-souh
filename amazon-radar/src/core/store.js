// Stockage local en fichiers JSON (dossier data/). Pas de base de données à installer.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export class JsonStore {
  constructor(dir) {
    this.dir = dir;
    this.queue = new Map(); // nom → promesse en cours (évite deux écritures simultanées)
  }

  path(name) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Nom de fichier invalide : ${name}`);
    return join(this.dir, `${name}.json`);
  }

  async read(name, fallback) {
    try {
      return JSON.parse(await readFile(this.path(name), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return structuredClone(fallback);
      throw new Error(`Fichier ${name}.json illisible : ${err.message}`);
    }
  }

  async write(name, value) {
    await mkdir(this.dir, { recursive: true });
    const file = this.path(name);
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 2));
    await rename(tmp, file); // remplacement atomique : jamais de fichier à moitié écrit
  }

  /** Lit, modifie et réécrit un fichier, une opération à la fois par fichier. */
  update(name, fallback, fn) {
    const prev = this.queue.get(name) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const current = await this.read(name, fallback);
        const result = await fn(current);
        await this.write(name, result === undefined ? current : result);
        return result === undefined ? current : result;
      });
    this.queue.set(name, next);
    return next;
  }
}
