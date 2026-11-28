import { boot, DRIVER, esc, getJson, gsap, kmoney, money, reduced, surfacing } from './common.js';

boot();

const book = await getJson('/data/book.json');
const truth = await getJson('/data/truth.json');
const $ = (id) => document.getElementById(id);
const label = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const slider = $('asof');
slider.max = String(book.perMonth.length - 1);
const start = Math.max(0, book.perMonth.findIndex((m) => m.asOf === '2025-10-01'));
slider.value = String(start);
const policyById = new Map(book.policies.map((p) => [p.id, p]));
const detailCache = new Map();
const detail = async (id) => detailCache.get(id) ?? detailCache.set(id, await getJson(`/data/policies/${id}.json`)).get(id);

function kpi(label, value, color) { return `<div class="kpi" style="--c:${color}"><b>${value}</b><span>${label}</span></div>`; }

async function render() {
  const i = Number(slider.value);
  const m = book.perMonth[i];
  slider.style.setProperty('--fill', `${(i / (book.perMonth.length - 1)) * 100}%`);
  $('asof-out').textContent = label(m.asOf);
  $('kpis').innerHTML = [
    kpi('policies in force', m.inForce, 'var(--ink)'),
    kpi('expected additional premium', kmoney(m.expectedAdditional), 'var(--buoy)'),
    kpi('expected return premium', kmoney(m.expectedReturn), 'var(--refund)'),
    kpi('audits completed', m.audited, 'var(--kelp)'),
  ].join('');

  // Each policy's row, as of this month.
  const rows = await Promise.all(book.policies.filter((p) => p.effective <= m.asOf).map(async (p) => {
    const d = await detail(p.id);
    const s = d.series.find((x) => x.asOf === m.asOf) ?? d.series.at(-1);
    return { p, s, d };
  }));
  const rank = (r) => (r.s.status === 'audited' ? 1 : r.s.driver !== 'none' ? 2 : 0);
  rows.sort((a, b) => rank(b) - rank(a) || Math.abs(b.s.p50 - b.s.estimate) - Math.abs(a.s.p50 - a.s.estimate));
  const max = Math.max(...rows.map((r) => Math.max(r.s.p90, r.s.estimate))) || 1;
  $('rows').innerHTML = rows.map(({ p, s, d }) => {
    const pct = (v) => `${Math.min(100, (v / max) * 100)}%`;
    const audited = s.status === 'audited' && d.audit;
    return `<tr class="row" data-id="${p.id}" tabindex="0">
      <td><b>${esc(p.insured)}</b><br><span class="mono" style="color:var(--ink-mute)">${p.id} · ${esc(p.city)}, ${p.state} · ${p.governing}${p.paygo ? ' · PAYGO' : ''}</span></td>
      <td><span class="driver ${audited ? 'audited' : s.driver}">${audited ? `Audited ${d.audit.variance >= 0 ? '+' : '−'}${kmoney(Math.abs(d.audit.variance))}` : DRIVER[s.driver]}</span></td>
      <td class="mono">${money(s.estimate)}</td>
      <td class="mono">${audited ? `<span class="c-kelp">audit ${money(d.audit.premium)}</span>` : `${money(s.p50)} <span style="color:var(--ink-mute)">(${kmoney(s.p10)}–${kmoney(s.p90)})</span>`}</td>
      <td><div class="rangebar" aria-hidden="true"><span class="band" style="left:${pct(s.p10)};width:calc(${pct(s.p90)} - ${pct(s.p10)})"></span><span class="mid" style="left:${pct(s.p50)}"></span><span class="est" style="left:${pct(s.estimate)}"></span></div></td>
    </tr>`;
  }).join('') || `<tr><td colspan="5" class="empty">No policies in force yet on this date.</td></tr>`;

  $('queue').innerHTML = m.queue.length ? m.queue.slice(0, 8).map((q) => {
    const cls = q.recommendation.startsWith('field') ? 'field' : q.recommendation.startsWith('mail') ? 'mail' : 'waive';
    return `<li><span class="rec ${cls}">${q.recommendation.toUpperCase()}</span> · <b>${esc(q.insured)}</b><br><span style="color:var(--ink-mute)">${esc(q.why)} · expected movement ${money(q.expectedAbsVariance)}</span></li>`;
  }).join('') : `<li class="empty">Nothing expiring in the next 60 days.</li>`;

  $('rules-sub').textContent = `${m.audited} audits completed · book additional-premium rate ${Math.round(m.bookRate * 100)}%`;
  $('rules').innerHTML = m.rules.length ? m.rules.map((r) => `<li><b>${esc(r.id)}</b> <span class="mono">${esc(r.condition)}</span><br>${esc(r.action)}<br><span style="color:var(--ink-mute)">${esc(r.rationale)} 95% lower bound ${Math.round(r.lowerBound * 100)}%.</span></li>`).join('')
    : `<li class="empty">No rule yet. A segment becomes a rule only when its additional-premium rate beats the book's at 95% confidence${m.audited < 8 ? ', and too few audits are in so far' : ''}.</li>`;

  if (!reduced) gsap.fromTo('#rows tr', { opacity: 0.35 }, { opacity: 1, duration: 0.4, stagger: 0.006 });
}

slider.addEventListener('input', render);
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
  const months = pts.map((s, k) => (k % 3 === 0 ? `<text x="${x(k)}" y="${H - 8}" text-anchor="middle">${label(s.asOf).replace(' 20', " '")}</text>` : '')).join('');
  const firstAlert = pts.findIndex((s) => s.driver !== 'none' && s.status === 'in_term');
  const alertMark = firstAlert >= 0 ? `<line x1="${x(firstAlert)}" x2="${x(firstAlert)}" y1="${T}" y2="${H - B}" stroke="#e2552b" stroke-dasharray="3 3"/><text x="${x(firstAlert) + 4}" y="${T + 10}" fill="#e2552b" style="fill:#e2552b">first alert</text>` : '';
  const audit = d.audit ? `<line x1="${L}" x2="${W - R}" y1="${y(d.audit.premium)}" y2="${y(d.audit.premium)}" stroke="#5c7a33" stroke-width="3" opacity=".85"/><text x="${W - R}" y="${y(d.audit.premium) - 6}" text-anchor="end" style="fill:#5c7a33">audit ${kmoney(d.audit.premium)}</text>` : '';
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Forecast over the policy term">${ticks}<path d="${band}" fill="rgba(23,75,71,.22)"/><path d="${est}" fill="none" stroke="#11201e" stroke-width="2" stroke-dasharray="6 4"/><path d="${p50}" fill="none" stroke="#174b47" stroke-width="2.5"/>${audit}${alertMark}${months}</svg></div>`;
}

async function open(id) {
  const d = await detail(id);
  const p = policyById.get(id);
  document.querySelectorAll('tr.row').forEach((r) => r.classList.toggle('sel', r.dataset.id === id));
  const f = d.finalForecast;
  const cite = (s) => esc(s).replace(/\[(E\d+)\]/g, '<a class="cite" href="#ev-$1">$1</a>');
  const t = truth[id];
  $('d-body').innerHTML = `
    <span class="tag">${id} · ${esc(p.broker)} · ${d.policy.effective} to ${d.policy.expiry}</span>
    <h2 id="d-title">${esc(d.policy.insured.name)}</h2>
    <p style="margin:0;color:var(--ink-mute)">${esc(d.submission.operations)} · ${esc(d.policy.insured.city)}, ${d.policy.insured.state} · EMR ${d.policy.emr}${d.policy.paygo ? ' · pay-as-you-go' : ''}</p>
    <h4>Forecast through the term</h4>
    ${chart(d)}
    <p class="mono" style="color:var(--ink-mute)">dashed = declared estimate · band = P10–P90 · line = P50${d.audit ? ' · olive = what the audit found' : ''}</p>
    <h4>Note for the underwriter (forecast the day before expiry)</h4>
    <div class="note-box">${cite(d.explanation.summary)}<p style="margin:10px 0 0"><b>Do now:</b> ${cite(d.explanation.action)}</p></div>
    <p class="mono" style="color:var(--ink-mute)">${d.explanation.method === 'llm' ? 'Phrased by a language model from the computed facts; citations checked against the evidence list.' : 'Written by template from the computed facts.'}</p>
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
  $('drawer').classList.add('open');
  $('drawer').scrollTop = 0;
}

await render();
surfacing();
const deep = new URLSearchParams(location.search).get('policy');
if (deep && policyById.has(deep)) open(deep);
