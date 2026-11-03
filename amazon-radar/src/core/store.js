// Stockage local en fichiers JSON (dossier data/). Pas de base de données à installer.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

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

  async writeNow(name, value) {
    await mkdir(this.dir, { recursive: true });
    const file = this.path(name);
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`; // nom unique : deux écritures ne se mélangent jamais
    await writeFile(tmp, JSON.stringify(value, null, 2));
    await rename(tmp, file); // remplacement atomique : jamais de fichier à moitié écrit
  }

  /** Une opération à la fois par fichier, dans l'ordre d'arrivée. */
  enqueue(name, task) {
    const prev = this.queue.get(name) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.queue.set(name, next);
    return next;
  }

  write(name, value) {
    return this.enqueue(name, () => this.writeNow(name, value));
  }

  /** Lit, modifie et réécrit un fichier, sans qu'une autre écriture s'intercale. */
  update(name, fallback, fn) {
    return this.enqueue(name, async () => {
      const current = await this.read(name, fallback);
      const result = await fn(current);
      const value = result === undefined ? current : result;
      await this.writeNow(name, value);
      return value;
    });
  }
}
