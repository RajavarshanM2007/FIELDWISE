import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runPipeline } from '../../scripts/lib/pipeline';
import { fileCache } from '../../scripts/lib/filecache';
import { api, at, cfg, emptyDb, iso, NOW, D, series, sid, suitableDb } from './fakeApi';

/**
 * End-to-end test of the one-command pipeline against the SYNTHETIC fake API.
 * Output goes to a throwaway temp directory — never to the project's data/ folder.
 */
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'fieldwise-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe('runPipeline end to end', () => {
  it('suitable data: writes all four reports + history + validation, prints a summary', async () => {
    const root = tmp(), lines: string[] = [];
    const out = await runPipeline(api(suitableDb(4)), cfg(), { dataDir: join(root, 'data'), webPublicDir: join(root, 'web'), cache: fileCache(join(root, 'cache')), say: (m = '') => lines.push(m) });
    for (const f of ['openaq-discovery-report.json', 'openaq-discovery-report.md', 'openaq-stations.csv', 'openaq-observations.csv', 'history.json', 'validation.json']) expect(existsSync(join(root, 'data', f)), f).toBe(true);
    expect(existsSync(join(root, 'web', 'validation.json'))).toBe(true);
    expect(out.validation.ran).toBe(true);
    const report = JSON.parse(readFileSync(join(root, 'data', 'openaq-discovery-report.json'), 'utf8'));
    expect(report.selectedWindow.assessment.classification).toBe('suitable');
    expect(report.validation.ran).toBe(true);
    const val = JSON.parse(readFileSync(join(root, 'data', 'validation.json'), 'utf8'));
    expect(val.provenance).toMatch(/real/); expect(val.suitability.classification).toBe('suitable'); expect(val.calibratedParamsOnTest.metrics.n).toBeGreaterThan(100);
    expect(JSON.parse(readFileSync(join(root, 'data', 'history.json'), 'utf8')).every((o: any) => o.provenance === 'replay')).toBe(true);
    const text = lines.join('\n');
    expect(text).toContain('SUMMARY'); expect(text).toContain('Can the real-data backtest run?  SUITABLE'); expect(text).toContain('Closest PM2.5 sensor to each ground');
    expect(text).not.toContain('k3y-secret');
  });

  it('insufficient data: reports and history are written, but NO validation file is produced', async () => {
    const root = tmp();
    const out = await runPipeline(api(suitableDb(2)), cfg(), { dataDir: join(root, 'data'), webPublicDir: join(root, 'web') });
    expect(out.validation.ran).toBe(false);
    expect(existsSync(join(root, 'data', 'validation.json'))).toBe(false);
    expect(existsSync(join(root, 'web', 'validation.json'))).toBe(false);
    expect(existsSync(join(root, 'data', 'openaq-discovery-report.md'))).toBe(true);
    expect(readFileSync(join(root, 'data', 'openaq-discovery-report.md'), 'utf8')).toContain('INSUFFICIENT');
  });

  it('nothing found at all still completes cleanly with empty-but-valid outputs', async () => {
    const root = tmp(), lines: string[] = [];
    const out = await runPipeline(api(emptyDb()), cfg({ extraLocationIds: [358451] }), { dataDir: join(root, 'data'), webPublicDir: join(root, 'web'), say: (m = '') => lines.push(m) });
    expect(out.result.sensors).toHaveLength(0); expect(out.validation.ran).toBe(false);
    expect(lines.join('\n')).toContain('Explicitly inspected 358451');
    expect(readFileSync(join(root, 'data', 'openaq-observations.csv'), 'utf8').trim().split('\n')).toHaveLength(1); // header only
    expect(out.result.errors.some((e) => e.step === 'location' && e.target === '358451')).toBe(true); // the 404 is recorded, not swallowed
  });

  it('a station that stopped reporting years ago is classified dormant and excluded, with the reason in the summary', async () => {
    const db = emptyDb(); const first = '2022-10-11T00:00:00Z', last = '2022-10-31T00:00:00Z';
    db.locs.push({ id: 358451, name: 'Vasanthapuram, Vellore - TNPCB', ...at(9, 3), first, last });
    db.latest[358451] = [{ sensorsId: sid(358451), value: 60, datetime: { utc: last } }]; db.sensor[sid(358451)] = { first, last };
    db.hours[sid(358451)] = series(Date.parse(first), Date.parse(last), () => 60);
    const root = tmp(), lines: string[] = [];
    const out = await runPipeline(api(db), cfg({ extraLocationIds: [358451] }), { dataDir: join(root, 'data'), webPublicDir: join(root, 'web'), say: (m = '') => lines.push(m) });
    const s = out.result.sensors[0];
    expect(s.status).toBe('dormant'); expect(s.latest?.ageHours).toBeGreaterThan(24 * 365 * 4);
    expect(lines.join('\n')).toMatch(/years old/); expect(out.validation.ran).toBe(false);
    expect(NOW - Date.parse(last)).toBeGreaterThan(4 * 365 * D);
    expect(iso(NOW)).toBeTruthy();
  });
});
