// Browser interaction tests (Windows + Edge). Run: npm run build:web; (cd web; npx vite preview --port 4173) then: node scripts/e2e-ui.mjs
import { spawn } from 'node:child_process';
const E = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 9333;
const proc = spawn(E, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, '--window-size=1440,1000', '--user-data-dir=' + process.env.TEMP + '/fw-e2e', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://localhost:${port}/json`)).json(); if (targets.find((t) => t.type === 'page')) break; } catch {} await sleep(250); }
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const errors = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value ?? a.description).join(' ')); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error'); return r.result.result.value; };
await send('Runtime.enable'); await send('Page.enable');
const go = async (url) => { await send('Page.navigate', { url }); await sleep(2500); };
const click = (txt, sel = 'button') => ev(`(()=>{const b=[...document.querySelectorAll('${sel}')].find(x=>x.textContent.trim().includes(${JSON.stringify(txt)}));if(!b)return false;b.click();return true})()`);
const verdict = () => ev(`document.querySelector('.verdict-word')?.textContent`);
const results = [];
const check = (name, ok, detail = '') => { results.push([ok ? 'PASS' : 'FAIL', name, detail]); };

// 1. simulated: sensor failure + stress lab
await go('http://localhost:4173/?mode=simulated');
const v0 = await verdict(); check('Simulated: initial verdict renders', ['GO', 'NO-GO', 'ABSTAIN'].includes(v0), v0);
await click('Stress lab', '[role=tab]'); await sleep(300);
check('Stress lab tab opens', await click('Fail the nearest sensor')); await sleep(600);
const v1 = await verdict(); const badge = await ev(`document.body.innerText.includes('EDITED')`);
check('Failing the nearest sensor recomputes the verdict and labels it edited', badge, `${v0} -> ${v1}`);
await click('Reset edits'); await sleep(400);
check('Reset restores the original verdict', (await verdict()) === v0);
await click('Readings & weights', '[role=tab]'); await sleep(300);
check('Evidence table lists sensors', (await ev(`document.querySelectorAll('.ev-row').length`)) >= 3);
await click('Flip analysis') ;
check('Flip + VOI chapters present', await ev(`document.body.innerText.includes('Flip analysis') && document.body.innerText.includes('Value of information')`));
// threshold input changes decision
await ev(`(()=>{const i=document.querySelector('input[type=number]');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'20');i.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(600);
const v2 = await verdict(); check('Changing the PM2.5 line changes the decision (60 -> 20)', v2 !== v0, `${v0} -> ${v2}`);

// 2. replay
await go('http://localhost:4173/?mode=vellore-replay');
const d0 = await ev(`document.querySelector('.chapter#decision, #decision') ? document.body.innerText.match(/\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2} UTC/)?.[0] : null`);
check('Replay: timeline renders with a date', !!d0, d0);
await click('Next change'); await sleep(500);
const d1 = await ev(`document.body.innerText.match(/\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2} UTC/)?.[0]`);
check('Next change moves time', d1 !== d0, `${d0} -> ${d1}`);
await click('+1 d'); await sleep(400);
const d2 = await ev(`document.body.innerText.match(/\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2} UTC/)?.[0]`);
check('+1 d steps a day', d2 !== d1, `${d1} -> ${d2}`);
await click('Play'); await sleep(1500);
const d3 = await ev(`document.body.innerText.match(/\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2} UTC/)?.[0]`);
check('Play advances time', d3 !== d2, `${d2} -> ${d3}`); await click('Pause');
check('Timeline legend distinguishes gaps from QC removals', await ev(`document.body.innerText.includes('Reporting gap') && document.body.innerText.includes('removed by quality control')`));
// scrub by pointer on svg
const before = d3;
await ev(`(()=>{const s=document.querySelector('svg[aria-label^="Timeline"]');const r=s.getBoundingClientRect();const o={bubbles:true,clientX:r.left+r.width*0.2,clientY:r.top+30,pointerId:1,buttons:1};s.dispatchEvent(new PointerEvent('pointerdown',o));})()`); await sleep(500);
const d4 = await ev(`document.body.innerText.match(/\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2} UTC/)?.[0]`);
check('Clicking the timeline scrubs to that time', d4 !== before, `${before} -> ${d4}`);

// 3. live + regional context
await go('http://localhost:4173/?mode=vellore-live');
check('Live: abstains without fresh local data', (await verdict()) === 'ABSTAIN');
const tiers = await ev(`['LOCAL','REGIONAL','DISTANT'].map(t=>document.body.innerText.includes(t))`);
check('Regional context groups LOCAL / REGIONAL / DISTANT', tiers.every(Boolean), JSON.stringify(tiers));
check('Regional/distant labelled context-only', (await ev(`(document.body.innerText.match(/CONTEXT ONLY/g)||[]).length`)) >= 2);
const markers = await ev(`document.querySelectorAll('svg[aria-label^="Map of"] g[tabindex]').length`);
const rows = await ev(`document.querySelectorAll('section[aria-label$="stations"] li').length`);
check('Map markers come from station data', markers > 0 && markers <= rows, `markers ${markers}, rows ${rows}`);
await ev(`(()=>{const g=document.querySelector('svg[aria-label^="Map of"] g[tabindex]');g.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));g.dispatchEvent(new FocusEvent('focus'));})()`);
await ev(`document.querySelector('svg[aria-label^="Map of"] g[tabindex]').focus()`); await sleep(300);
check('Hovering/focusing a marker shows its label', await ev(`!!document.querySelector('svg[aria-label^="Map of"] text[stroke]')`));
const bad = await ev(`document.body.innerText.includes('LIVE') && !document.body.innerText.includes('NOT LIVE') ? 'LIVE shown!' : 'ok'`);
check('Vellore is never labelled LIVE without fresh data', bad === 'ok', bad);

// 4. chennai
await go('http://localhost:4173/?mode=chennai');
check('Chennai validation labelled Chennai, not Vellore', await ev(`document.body.innerText.includes('Chennai, not Vellore') || document.body.innerText.includes('not Vellore')`));
await go('http://localhost:4173/?mode=chennai&tab=live');
const cv = await verdict();
check('Chennai live tab shows a decision or the locked state', !!cv || (await ev(`document.body.innerText.includes('Live demo unavailable')`)), String(cv));

// 5. nav
await go('http://localhost:4173/');
for (const t of ['Vellore 2025', 'Chennai', 'Simulated']) { await click(t, '[role=tab].mode'); await sleep(300); }
check('Mode navigation switches modes', (await ev(`location.search`)).includes('simulated'));
check('No console errors / exceptions', errors.length === 0, errors.slice(0, 3).join(' | '));

for (const r of results) console.log(r[0], '-', r[1], r[2] ? `(${r[2]})` : '');
ws.close(); proc.kill();
process.exit(results.some((r) => r[0] === 'FAIL') ? 1 : 0);
