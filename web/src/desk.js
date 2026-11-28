import { boot, DRIVER, esc, getJson, gsap, kmoney, money, reduced, surfacing } from './common.js';

boot();

const $ = (id) => document.getElementById(id);
const label = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const months = [];
for (let d = new Date(Date.UTC(2025, 0, 1)); d <= new Date(Date.UTC(2026, 9, 1)); d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 10));
const truth = await getJson('/data/truth.json');
const slider = $('asof');
slider.max = String(months.length - 1);
slider.value = String(months.indexOf('2025-10-01'));
const asOfNow = () => months[Number(slider.value)];
const api = (path) => getJson(`/api/v1${path}`);

function kpi(text, value, color) { return `<div class="kpi" style="--c:${color}"><b>${value}</b><span>${text}</span></div>`; }

let ticket = 0;
async function render() {
  const mine = ++ticket;
  const i = Number(slider.value);
  const at = months[i];
  slider.style.setProperty('--fill', `${(i / (months.length - 1)) * 100}%`);
  $('asof-out').textContent = label(at);
  $('live').textContent = 'computing…';
  const t0 = performance.now();
  const [book, rows] = await Promise.all([api(`/book?asOf=${at}`), api(`/policies?asOf=${at}`)]);
  if (mine !== ticket) return; // a newer slider position won
  $('live').textContent = `computed by the engine just now in ${Math.round(performance.now() - t0)} ms`;
  $('kpis').innerHTML = [
    kpi('policies in force', book.inForce, 'var(--ink)'),
    kpi('expected additional premium', kmoney(book.expectedAdditional), 'var(--buoy)'),
    kpi('expected return premium', kmoney(book.expectedReturn), 'var(--refund)'),
    kpi('audits completed', book.audited, 'var(--kelp)'),
  ].join('');

  const rank = (r) => (r.status === 'audited' ? 1 : r.driver !== 'none' ? 2 : 0);
  rows.sort((a, b) => rank(b) - rank(a) || Math.abs(b.p50 - b.estimate) - Math.abs(a.p50 - a.estimate));
  const max = Math.max(...rows.map((r) => Math.max(r.p90, r.estimate))) || 1;
  $('rows').innerHTML = rows.map((r) => {
    const pct = (v) => `${Math.min(100, (v / max) * 100)}%`;
    const audited = r.status === 'audited' && r.audit;
    return `<tr class="row" data-id="${r.policyId}" tabindex="0">
      <td><b>${esc(r.insured)}</b><br><span class="mono" style="color:var(--ink-mute)">${r.policyId} · ${esc(r.city)}, ${r.state} · ${r.governing}${r.paygo ? ' · PAYGO' : ''}</span></td>
      <td><span class="driver ${audited ? 'audited' : r.driver}">${audited ? `Audited ${r.audit.variance >= 0 ? '+' : '−'}${kmoney(Math.abs(r.audit.variance))}` : DRIVER[r.driver]}</span></td>
      <td class="mono">${money(r.estimate)}</td>
      <td class="mono">${audited ? `<span class="c-kelp">audit ${money(r.audit.premium)}</span>` : `${money(r.p50)} <span style="color:var(--ink-mute)">(${kmoney(r.p10)}–${kmoney(r.p90)})</span>`}</td>
      <td><div class="rangebar" aria-hidden="true"><span class="band" style="left:${pct(r.p10)};width:calc(${pct(r.p90)} - ${pct(r.p10)})"></span><span class="mid" style="left:${pct(r.p50)}"></span><span class="est" style="left:${pct(r.estimate)}"></span></div></td>
    </tr>`;
  }).join('') || `<tr><td colspan="5" class="empty">No policies in force yet on this date.</td></tr>`;

  $('queue').innerHTML = book.queue.length ? book.queue.slice(0, 8).map((q) => {
    const cls = q.recommendation.startsWith('field') ? 'field' : q.recommendation.startsWith('mail') ? 'mail' : 'waive';
    return `<li><span class="rec ${cls}">${q.recommendation.toUpperCase()}</span> · <b>${esc(q.insured)}</b><br><span style="color:var(--ink-mute)">${esc(q.why)} · expected movement ${money(q.expectedAbsVariance)}</span></li>`;
  }).join('') : `<li class="empty">Nothing expiring in the next 60 days.</li>`;

  const rules = book.feedback.rules;
  $('rules-sub').textContent = `${book.audited} audits completed · book additional-premium rate ${Math.round(book.feedback.bookRate * 100)}%`;
  $('rules').innerHTML = rules.length ? rules.map((r) => `<li><b>${esc(r.id)}</b> <span class="mono">${esc(r.condition)}</span><br>${esc(r.action)}<br><span style="color:var(--ink-mute)">${esc(r.rationale)} 95% lower bound ${Math.round(r.lowerBound * 100)}%.</span></li>`).join('')
    : `<li class="empty">No rule yet. A segment becomes a rule only when its additional-premium rate beats the book's at 95% confidence${book.audited < 8 ? ', and too few audits are in so far' : ''}.</li>`;
  $('csv').href = `/api/v1/guidelines.csv?asOf=${at}`;
  if (!reduced) gsap.fromTo('#rows tr', { opacity: 0.35 }, { opacity: 1, duration: 0.4, stagger: 0.006 });
}

let debounce;
slider.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(render, 90); });
$('rows').addEventListener('click', (e) => { const tr = e.target.closest('tr.row'); if (tr) open(tr.dataset.id); });
$('rows').addEventListener('keydown', (e) => { const tr = e.target.closest('tr.row'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(tr.dataset.id); } });
$('d-close').addEventListener('click', close);
addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
function close() { $('drawer').classList.remove('open'); document.querySelectorAll('tr.row.sel').forEach((r) => r.classList.remove('sel')); }

function chart(d) {
  const pts = d.series;
  const W = 640, H = 220, L = 54, R = 12, T = 14, B = 28;
  const all = pts.flatMap((s) => [s.p10, s.p90, s.estimate]).concat(d.audit ? [d.audit.premium] : []);
  const lo = Math.min(...all) * 0.9, hi = Math.max(...all) * 1.05;
  const x = (k) => L + (k / Math.max(1, pts.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const band = `M${pts.map((s, k) => `${x(k)},${y(s.p90)}`).join(' L')} L${pts.map((s, k) => `${x(pts.length - 1 - k)},${y(pts[pts.length - 1 - k].p10)}`).join(' L')} Z`;
  const p50 = pts.map((s, k) => `${k ? 'L' : 'M'}${x(k)},${y(s.p50)}`).join(' ');
  const est = pts.map((s, k) => `${k ? 'L' : 'M'}${x(k)},${y(s.estimate)}`).join(' ');
  const ticks = [lo, (lo + hi) / 2, hi].map((v) => `<text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${kmoney(v)}</text><line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="rgba(17,32,30,.1)"/>`).join('');
  const ms = pts.map((s, k) => (k % 3 === 0 ? `<text x="${x(k)}" y="${H - 8}" text-anchor="middle">${label(s.asOf).replace(' 20', " '")}</text>` : '')).join('');
  const first = pts.findIndex((s) => s.driver !== 'none' && s.status === 'in_term');
  const alertMark = first >= 0 ? `<line x1="${x(first)}" x2="${x(first)}" y1="${T}" y2="${H - B}" stroke="#e2552b" stroke-dasharray="3 3"/><text x="${x(first) + 4}" y="${T + 10}" style="fill:#e2552b">first alert</text>` : '';
  const audit = d.audit ? `<line x1="${L}" x2="${W - R}" y1="${y(d.audit.premium)}" y2="${y(d.audit.premium)}" stroke="#5c7a33" stroke-width="3" opacity=".85"/><text x="${W - R}" y="${y(d.audit.premium) - 6}" text-anchor="end" style="fill:#5c7a33">audit ${kmoney(d.audit.premium)}</text>` : '';
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Forecast over the policy term">${ticks}<path d="${band}" fill="rgba(23,75,71,.22)"/><path d="${est}" fill="none" stroke="#11201e" stroke-width="2" stroke-dasharray="6 4"/><path d="${p50}" fill="none" stroke="#174b47" stroke-width="2.5"/>${audit}${alertMark}${ms}</svg></div>`;
}

const cite = (s) => esc(s).replace(/\[(E\d+)\]/g, '<a class="cite" href="#ev-$1">$1</a>');

async function open(id) {
  document.querySelectorAll('tr.row').forEach((r) => r.classList.toggle('sel', r.dataset.id === id));
  $('d-body').innerHTML = '<p class="empty">Computing this policy…</p>';
  $('drawer').classList.add('open');
  const d = await api(`/policies/${id}/detail`);
  const f = d.finalForecast;
  const t = truth[id];
  $('d-body').innerHTML = `
    <span class="tag">${id} · ${esc(d.policy.broker)} · ${d.policy.effective} to ${d.policy.expiry}</span>
    <h2 id="d-title">${esc(d.policy.insured.name)}</h2>
    <p style="margin:0;color:var(--ink-mute)">${esc(d.submission.operations)} · ${esc(d.policy.insured.city)}, ${d.policy.insured.state} · EMR ${d.policy.emr}${d.policy.paygo ? ' · pay-as-you-go' : ''}</p>
    <h4>Forecast through the term</h4>
    ${chart(d)}
    <p class="mono" style="color:var(--ink-mute)">dashed = declared estimate · band = P10–P90 · line = P50${d.audit ? ' · olive = what the audit found' : ''}</p>
    <h4>Note for the underwriter (forecast the day before expiry)</h4>
    <div class="note-box" id="note"><span class="mono">Writing the note: live call to the model…</span></div>
    <p class="mono" style="color:var(--ink-mute)" id="note-meta"></p>
    <h4>What moved the forecast</h4>
    ${f.components.length ? f.components.map((c) => `<div class="comp"><span>${esc(c.label)} <span style="color:var(--ink-mute)">· ${Math.round(c.probability * 100)}% likely</span> ${c.evidence.map((e) => `<a class="cite" href="#ev-${e}">${e}</a>`).join(' ')}</span><b class="mono" style="color:${c.expectedDelta >= 0 ? 'var(--buoy)' : 'var(--refund)'}">${c.expectedDelta >= 0 ? '+' : '−'}${money(Math.abs(c.expectedDelta))}</b></div>`).join('') : '<p class="empty">Nothing moved it: the forecast sits on the estimate.</p>'}
    <h4>Evidence</h4>
    <ul class="evidence">${d.evidence.map((e) => `<li id="ev-${e.id}"><a class="cite">${e.id}</a> <b>${esc(e.kind.replace(/_/g, ' '))}</b> · ${e.observedAt}<br>“${esc(e.quote)}”<br><span style="color:var(--ink-soft)">${esc(e.note)}</span><br><span class="src">${esc(e.source)}</span></li>`).join('') || '<li class="empty">No evidence needed.</li>'}</ul>
    <h4>At submission</h4>
    <p style="font-size:14.5px">GIA: <b>${esc(d.submission.gia.decision)}</b> (${esc(d.submission.gia.reasons.join('; '))}). Classification: <b>${d.submission.classification.wcCode}</b> ${esc(d.submission.classification.title)} at ${d.submission.classification.confidence}. Declared: ${d.policy.estimated.map((l) => `${l.classCode} ${money(l.payroll)}`).join(', ')}.</p>
    ${d.audit ? `<h4>What the audit found (${d.audit.completedAt})</h4>
      <p style="font-size:14.5px">Premium <b class="c-kelp">${money(d.audit.premium)}</b>, ${d.audit.variance >= 0 ? 'additional' : 'return'} ${money(Math.abs(d.audit.variance))} against the estimate. ${d.audit.employees} employees, raw payroll ${money(d.audit.rawPayroll)}, rated ${money(d.audit.ratedPayroll)}.</p>
      <ul class="evidence">${d.audit.notes.slice(0, 6).map((n) => `<li><b>${esc(n.rule.replace(/_/g, ' '))}</b> · ${esc(n.who)}: ${esc(n.detail)}</li>`).join('')}</ul>` : ''}
    <h4>Ground truth (the generator's label, which the engine never reads)</h4>
    <p class="mono">${t.scenario.replace(/_/g, ' ')} · expected driver ${t.expectedDriver.replace(/_/g, ' ')} · final driver ${f.driver.replace(/_/g, ' ')} ${t.expectedDriver === f.driver ? '✓' : '✗'}</p>`;
  $('drawer').scrollTop = 0;
  // The note is written live, every time.
  const r = await fetch(`/api/v1/policies/${id}/explain?asOf=${f.asOf}`);
  const note = await r.json();
  const n = note.summary ? note : note.fallback;
  if (!n) { $('note').textContent = note.error ?? 'Could not write the note.'; return; }
  $('note').innerHTML = `${cite(n.summary)}<p style="margin:10px 0 0"><b>Do now:</b> ${cite(n.action)}</p>`;
  $('note-meta').textContent = r.status === 429 ? `${note.error} Showing the template note.` : n.method === 'llm' ? `Written just now by ${n.model} in ${n.ms} ms from the computed facts; citations checked against the evidence list.` : 'Written by template from the computed facts (no model available).';
}

// ---------- feed a signal ----------
const SAMPLES = {
  job_posting: { name: 'OAKLINE BUILDERS', city: 'Orlando', state: 'FL', text: 'Oakline Builders is hiring 3 Roofers in Orlando, FL. Shingle and reroof experience required; harness provided.' },
  permit: { name: 'Oakline Builders LLC', city: 'Orlando', state: 'FL', text: 'Residential reroof, full tear-off at 410 Elm St, Orlando. Contractor: Oakline Builders LLC.' },
  website_change: { name: 'Greenleaf Lawn & Garden', city: 'Tampa', state: 'FL', text: 'Our services: Weekly mowing; Mulch and planting; Tree trimming and tree removal. New: tree removal crews now available.' },
};
function fill(kind) {
  const s = SAMPLES[kind];
  $('sg-name').value = s.name; $('sg-city').value = s.city; $('sg-state').value = s.state; $('sg-text').value = s.text;
}
$('sg-kind').addEventListener('change', (e) => fill(e.target.value));
fill('job_posting');
$('sg-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const at = asOfNow();
  const kind = $('sg-kind').value;
  const observed = new Date(Date.parse(`${at}T00:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10);
  const body = { id: `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, kind, observedAt: observed, source: 'https://tideline.sudeepgowda.tech/desk/ (typed by a visitor)', confidence: 0.9, subject: { name: $('sg-name').value, city: $('sg-city').value, state: $('sg-state').value }, text: $('sg-text').value, ...(kind === 'permit' ? { value: 24000, data: { subcontractors: [] } } : {}) };
  $('sg-out').innerHTML = '<p class="mono">Sending: validate → match → read with the model → re-forecast…</p>';
  const r = await fetch(`/api/v1/signals?asOf=${at}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!r.ok) { $('sg-out').innerHTML = `<p class="empty">${esc(d.error ?? 'Failed')}</p>`; return; }
  const m = d.match;
  const codes = (d.reading?.codes ?? []).map((c) => `<b>${c.classCode}</b> at ${c.confidence.toFixed(2)} “${esc(c.quote)}”`).join('<br>') || 'no class of work found';
  const fc = d.forecast;
  $('sg-out').innerHTML = `<ul class="evidence">
    <li><b>Matched:</b> ${m.status === 'matched' ? `${esc(m.policyId)} (score ${m.score})` : esc(m.status)} <span style="color:var(--ink-mute)">${esc(m.reasons.join(', '))}</span></li>
    <li><b>Read as:</b><br>${codes}</li>
    ${fc ? `<li><b>Forecast as of ${label(fc.asOf)}:</b> ${money(fc.before.p50)} → <b style="color:var(--buoy)">${money(fc.after.p50)}</b> (${kmoney(fc.after.p10)}–${kmoney(fc.after.p90)}) · driver ${esc(DRIVER[fc.after.driver])}</li>` : '<li class="empty">Not attached to any policy, so no forecast moved.</li>'}
    <li class="mono" style="color:var(--ink-mute)">${d.model ? `read live by ${esc(d.model)} · ${d.ms} ms end to end` : 'keyword reader (no model configured)'} · applied to a fresh copy of the book, so other visitors don't see it</li></ul>`;
});

await render();
surfacing();
const deep = new URLSearchParams(location.search).get('policy');
if (deep) open(deep);
