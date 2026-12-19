import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Cache } from '../../backend/src/discovery';

/** Small on-disk response cache. Keys are hashed; the API key never enters a cache key or value. */
export function fileCache(dir: string): Cache {
  mkdirSync(dir, { recursive: true });
  const path = (key: string) => join(dir, `${createHash('sha1').update(key).digest('hex')}.json`);
  return {
    async get(key, ttlMs) {
      const p = path(key);
      if (!existsSync(p)) return undefined;
      try { const { t, v } = JSON.parse(readFileSync(p, 'utf8')); return Date.now() - t <= ttlMs ? v : undefined; } catch { return undefined; }
    },
    async set(key, value) { writeFileSync(path(key), JSON.stringify({ t: Date.now(), v: value === undefined ? null : value })); },
  };
}
