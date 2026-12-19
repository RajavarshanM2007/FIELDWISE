// Browser check of the API-connected frontend (Windows + Edge). Not an AWS test: it uses the LOCAL emulation, and proves
// the wiring (VITE_API_URL -> /grounds/{id}/evidence -> UI), the honest source label, and the visible fallback.
//   1. PORT=8793 npx tsx scripts/local-server.ts            (terminal A)
//   2. VITE_API_URL=http://localhost:8793 npm run build:web; (cd web; npx vite preview --port 4173)   (terminal B)
//   3. node scripts/e2e-api.mjs                              (it stops the API itself to test the fallback: pass --api-pid <pid>)
import { spawn, execSync } from 'node:child_process';
const E = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const pidArg = process.argv.indexOf('--api-pid'); const apiPid = pidArg > 0 ? Number(process.argv[pidArg + 1]) : null;
const port = 9334;
const proc = spawn(E, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, '--window-size=1440,1000', '--user-data-dir=' + process.env.TEMP + '/fw-e2e-api', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://localhost:${port}/json`)).json(); if (targets.find((t) => t.type === 'page')) break; } catch {} await sleep(250); }
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.result.value;
await send('Runtime.enable'); await send('Page.enable');
const go = async (url) => { await send('Page.navigate', { url }); await sleep(3500); };
const text = () => ev('document.body.innerText');
const results = []; const check = (n, ok, d = '') => results.push([ok ? 'PASS' : 'FAIL', n, d]);

await go('http://localhost:4173/?mode=vellore-live');
let t = await text();
check('API-connected build offers the API as a source, labelled honestly as local emulation', t.includes('Local API (emulation, not AWS)'));
check('Evidence is read from the API (and says so)', t.includes('Evidence read from') && !t.includes('contacting API'));
check('Never labelled AWS while on the emulator', !t.includes('AWS Lambda + DynamoDB'));
check('Decision still renders (ABSTAIN: nothing fresh locally)', (await ev("document.querySelector('.verdict-word')?.textContent")) === 'ABSTAIN');
check('Regional context still shown, from the snapshot', t.includes('REGIONAL') && t.includes('bundled snapshot'));
await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Bundled snapshot'))?.click()`); await sleep(500);
t = await text();
check('Switching to the bundled snapshot works', t.includes('Snapshot retrieved'));

if (apiPid) {
  execSync(`taskkill /PID ${apiPid} /F`, { stdio: 'ignore' }); await sleep(800);
  await go('http://localhost:4173/?mode=vellore-live');
  t = await text();
  check('API down: says so and falls back to the snapshot (no blank page, nothing invented)', t.includes('API unreachable') && t.includes('Snapshot retrieved') && (await ev("document.querySelector('.verdict-word')?.textContent")) === 'ABSTAIN');
}
for (const r of results) console.log(r[0], '-', r[1], r[2] ? `(${r[2]})` : '');
ws.close(); proc.kill();
process.exit(results.some((r) => r[0] === 'FAIL') ? 1 : 0);
