// Live demo: start the REST API, feed two new in-term signals for one policy and watch its
// forecast move, then ask the MCP server for alerts and a note. Run: node scripts/live-demo.mjs
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const PORT = 8790;
const API = `http://localhost:${PORT}`;
const AS_OF = '2025-10-01';
const POLICY = 'POL-1010';
const env = { ...process.env, LLM_PROVIDER: 'none', NODE_NO_WARNINGS: '1' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const c = { dim: (s) => `\x1b[2m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m`, sea: (s) => `\x1b[36m${s}\x1b[0m`, buoy: (s) => `\x1b[38;5;208m${s}\x1b[0m`, ok: (s) => `\x1b[32m${s}\x1b[0m` };
const say = async (s, ms = 900) => { console.log(s); await sleep(ms); };
const cmd = async (s) => { console.log(`\n${c.dim('$')} ${c.b(s)}`); await sleep(700); };

const api = spawn('node', ['src/api/server.ts'], { env: { ...env, PORT: String(PORT) }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { if ((await fetch(`${API}/health`)).ok) break; } catch {} await sleep(150); }

await cmd(`curl ${API}/v1/policies/${POLICY}/nowcast?asOf=${AS_OF}`);
const before = await (await fetch(`${API}/v1/policies/${POLICY}/nowcast?asOf=${AS_OF}`)).json();
const insured = (await (await fetch(`${API}/v1/policies?asOf=${AS_OF}`)).json()).find((p) => p.policyId === POLICY);
await say(`${c.b(insured.insured)} · carpentry (5645) · ${POLICY}`);
await say(`declared ${money(before.estimatePremium)} · forecast audit ${c.sea(money(before.p50))} (${money(before.p10)}–${money(before.p90)}) · driver ${before.driver}`, 1600);

const post = async (signal, label) => {
  await cmd(`curl -X POST ${API}/v1/signals -d '${label}'`);
  const r = await (await fetch(`${API}/v1/signals?asOf=${AS_OF}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(signal) })).json();
  await say(`matched  ${c.ok(r.match.status)} → ${r.match.policyId} (score ${r.match.score}: ${r.match.reasons.join(', ')})`);
  await say(`read as  ${r.reading.codes.map((x) => `${x.classCode} at ${x.confidence.toFixed(2)}  "${x.quote}"`).join(' · ')}`);
  const a = r.forecast.after;
  await say(`forecast ${money(r.forecast.before.p50)} → ${c.buoy(money(a.p50))} (${money(a.p10)}–${money(a.p90)}) · driver ${a.driver === 'none' ? a.driver : c.buoy(a.driver)}`, 1800);
};
await post({ id: 'live_job_1', kind: 'job_posting', observedAt: '2025-09-15', source: 'https://jobs.example/posting/424242', confidence: 0.9, subject: { name: 'OAKLINE BUILDERS', city: 'Orlando', state: 'FL' }, text: 'Oakline Builders is hiring 3 Roofers in Orlando, FL. Shingle and reroof experience required; harness provided.' }, '{job post: "OAKLINE BUILDERS is hiring 3 Roofers"}');
await post({ id: 'live_permit_1', kind: 'permit', observedAt: '2025-09-24', source: 'https://permits.orlando.example/record/77821', confidence: 0.95, subject: { name: 'Oakline Builders LLC', city: 'Orlando', state: 'FL' }, text: 'Residential reroof, full tear-off at 410 Elm St, Orlando. Contractor: Oakline Builders LLC.', value: 24000 }, '{permit: "Residential reroof, full tear-off"}');
api.kill();

await cmd('mcp: list_alerts, explain_policy   (node src/mcp/server.ts over stdio)');
const mcp = new Client({ name: 'demo', version: '1' });
await mcp.connect(new StdioClientTransport({ command: 'node', args: ['src/mcp/server.ts'], env }));
const tools = (await mcp.listTools()).tools.map((t) => t.name);
await say(`tools    ${tools.join(', ')}`);
const alerts = JSON.parse((await mcp.callTool({ name: 'list_alerts', arguments: { asOf: AS_OF } })).content[0].text);
await say(`alerts   ${alerts.length} policies on ${AS_OF}; top: ${alerts.slice(0, 3).map((x) => `${x.insured} (${x.driver})`).join(', ')}`, 1400);
const note = JSON.parse((await mcp.callTool({ name: 'explain_policy', arguments: { policyId: 'POL-1033', asOf: AS_OF } })).content[0].text);
await say(`note     ${note.summary.slice(0, 230)}…`, 2400);
await mcp.close();
