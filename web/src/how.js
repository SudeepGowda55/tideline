import { boot, esc, getJson, money } from './common.js';
// The engine's own modules, running in the browser.
import { Matcher } from '../../src/engine/match.ts';
import { rateAudit, rateLines } from '../../src/domain/rules.ts';

boot();
const $ = (id) => document.getElementById(id);

// ---------- matcher over the real 48 insureds ----------
const insureds = await getJson('/api/v1/insureds');
const details = insureds.map((x) => ({ policy: { id: x.id, insured: x.insured } }));
const matcher = new Matcher();
for (const d of details) matcher.add({ id: d.policy.id, insured: d.policy.insured });

function runMatch() {
  const subject = { name: $('m-name').value, street: '', city: $('m-city').value, state: $('m-state').value, zip: '', ...($('m-phone').value ? { phone: $('m-phone').value } : {}), ...($('m-fein').value ? { fein: $('m-fein').value } : {}) };
  const r = matcher.match(subject);
  const d = details.find((x) => x.policy.id === r.policyId);
  const verdict = { matched: ['Matched', 'var(--kelp)'], review: ['Sent to review', 'var(--buoy)'], unmatched: ['No match', 'var(--ink-mute)'] }[r.status];
  $('m-out').innerHTML = `<div class="kpi" style="--c:${verdict[1]}"><b>${verdict[0]}</b><span>score ${r.score.toFixed(2)} (match at 0.50, review at 0.32)${d ? ` · best candidate <strong>${esc(d.policy.insured.name)}</strong>, ${esc(d.policy.insured.city)} ${d.policy.insured.state}, ${d.policy.id}` : ''}</span></div>
    <ul class="evidence" style="margin-top:8px">${r.reasons.map((x) => `<li class="mono">${esc(x)}</li>`).join('')}</ul>`;
}
$('m-form').addEventListener('input', runMatch);
runMatch();

// ---------- audit rules ----------
function runRules() {
  const n = (id) => Math.max(0, Number($(id).value) || 0);
  const state = $('r-state').value;
  const wages = n('r-wages'), ot = Math.min(n('r-ot'), wages), off = n('r-off'), cl = n('r-cl'), sub = n('r-sub');
  const report = {
    id: 'demo', completedAt: '2026-01-01', periodStart: '2025-01-01', periodEnd: '2026-01-01', form941Wages: 0,
    employer: { name: 'Demo', street: '', city: '', state, zip: '' },
    employees: [
      { name: 'Roofer', classCode: '5551', duties: 'field', officer: false, grossWages: wages, overtimePay: ot, overtimeMultiplier: 1.5 },
      { name: 'Officer', classCode: '8810', duties: 'clerical', officer: true, grossWages: off, overtimePay: 0, overtimeMultiplier: 1.5 },
      { name: 'Clerk', classCode: '8810', duties: $('r-duty').value, officer: false, grossWages: cl, overtimePay: 0, overtimeMultiplier: 1.5 },
    ],
    subcontractors: sub ? [{ name: 'Uninsured sub', amount: sub, coiOnFile: false, workClass: '5551' }] : [],
  };
  const audited = rateAudit(report, 1);
  const naive = rateLines([{ classCode: '5551', payroll: wages }, { classCode: '8810', payroll: off + cl }], 1);
  $('r-out').innerHTML = `<div class="grid two" style="gap:10px">
      <div class="kpi" style="--c:var(--ink-mute)"><b>${money(naive.premium)}</b><span>naive: gross wages as reported</span></div>
      <div class="kpi" style="--c:var(--sea)"><b>${money(audited.premium)}</b><span>what an audit would charge</span></div>
    </div>
    <ul class="evidence" style="margin-top:10px">${audited.notes.map((x) => `<li><b>${esc(x.rule.replace(/_/g, ' '))}</b> · ${esc(x.who)}: ${esc(x.detail)} <span class="mono">(${x.amount >= 0 ? '+' : '−'}${money(Math.abs(x.amount))} payroll)</span></li>`).join('') || '<li class="empty">No adjustments: the naive figure is right here.</li>'}</ul>
    <p class="mono" style="color:var(--ink-mute);margin:8px 0 0">Rated payroll ${audited.lines.map((l) => `${l.classCode} ${money(l.payroll)}`).join(' · ')}</p>`;
}
$('r-form').addEventListener('input', runRules);
runRules();

// ---------- the reader: a live model call ----------
$('c-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('c-out').innerHTML = '<p class="mono">Reading: live call to the model…</p>';
  const r = await fetch('/api/v1/classify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: $('c-text').value }) });
  const d = await r.json();
  if (!r.ok && !d.keywords) { $('c-out').innerHTML = `<p class="empty">${esc(d.error ?? 'Failed')}</p>`; return; }
  const row = (c, title) => `<li><b>${c.classCode}</b> ${esc(title ?? '')} <span class="mono">· ${c.confidence.toFixed(2)}</span><br>“${esc(c.quote)}”</li>`;
  const kw = d.keywords.codes;
  $('c-out').innerHTML = `${d.reading ? `<h3 style="margin:0">Model</h3><ul class="evidence">${d.reading.codes.filter((c) => d.titles?.[c.classCode]).map((c) => row(c, d.titles[c.classCode])).join('') || '<li class="empty">No class of work found.</li>'}</ul><p class="mono" style="color:var(--ink-mute)">${esc(d.model)} · ${d.ms} ms · includes keyword hits as a safety net</p>` : `<p class="empty">${esc(d.error ?? 'No model configured.')}</p>`}
    <h3 style="margin:12px 0 0">Keywords alone</h3><ul class="evidence">${kw.map((c) => row(c)).join('') || '<li class="empty">No keyword matched.</li>'}</ul>`;
});
