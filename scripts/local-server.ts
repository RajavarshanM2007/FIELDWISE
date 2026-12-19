/**
 * LOCAL demo backend (no AWS account, no cloud resources, no cost).
 *   EventBridge schedule  -> setInterval every 30 min calling the real `ingest()` (needs OPENAQ_API_KEY)
 *   Lambda ingest/api     -> the same handler code the CDK stack deploys
 *   API Gateway HTTP API  -> backend/src/local.ts (Node http adapter)
 *   DynamoDB              -> in-memory store implementing the same Store interface as DynamoStore
 * Without a key the store is seeded from web/public/live-snapshot.json (real readings, real timestamps, usually stale -> ABSTAIN).
 */
import { readFileSync } from 'node:fs';
import { createLocalApiServer } from '../backend/src/local';
import { OpenAQ } from '../backend/src/openaq';
import { ingest } from '../backend/src/service';
import type { GroundConfig } from '../backend/src/service';
import { MemoryStore } from '../backend/src/store';

const PORT = Number(process.env.PORT ?? 8787);
const grounds: GroundConfig[] = JSON.parse(readFileSync('infra/grounds.json', 'utf8'));
const store = new MemoryStore();

async function refresh() {
  const key = process.env.OPENAQ_API_KEY;
  if (key) {
    const s = await ingest(new OpenAQ(key, undefined, 250, { maxRetries: 2, maxDelayMs: 10000 }), store, grounds);
    console.log(`[ingest ${new Date().toISOString()}]`, JSON.stringify(s));
    return 'live OpenAQ ingest';
  }
  const snap = JSON.parse(readFileSync('web/public/live-snapshot.json', 'utf8'));
  for (const g of snap.grounds) for (const s of g.stations) {
    if (s.tier !== 'local' || s.duplicateOf || s.isMobile || s.value == null || !s.obsUtc) continue;
    await store.putObservations([{ stationId: s.stationId, name: s.name, lat: s.lat, lon: s.lon, value: s.value, timestamp: s.obsUtc, sensorClass: s.sensorClass, provenance: 'measured', source: `openaq:${s.provider}` }]);
    await store.linkStation(g.ground.id, s.stationId);
  }
  return `snapshot from ${snap.retrievedAtUtc} (set OPENAQ_API_KEY for a live ingest; old readings will correctly be treated as stale)`;
}

const how = await refresh();
setInterval(() => refresh().catch((e) => console.error('ingest failed:', (e as Error).message)), 30 * 60_000).unref();
createLocalApiServer(store, grounds).listen(PORT, () => {
  console.log(`FIELDWISE local API on http://localhost:${PORT}  (data: ${how})`);
  console.log('LOCAL EMULATION — not an AWS deployment. Routes: /health /grounds /grounds/{id}/evidence /grounds/{id}/decision');
});
