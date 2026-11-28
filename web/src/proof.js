import { boot, DRIVER, esc, getJson, gsap, money, reduced, ScrollTrigger, surfacing } from './common.js';

boot();
const $ = (id) => document.getElementById(id);
const [held, metrics, truth, book] = await Promise.all([getJson('/data/heldout.json'), getJson('/data/metrics.json'), getJson('/data/truth.json'), getJson('/data/book.json')]);
const S = held.summary;
const rng = (k, f = (x) => x) => `range ${f(S[k].min)} to ${f(S[k].max)}`;
const pct = (x) => `${Math.round(x * 100)}%`;

$('held').innerHTML = [
  [`${S.driverCorrect12.mean.toFixed(1)}/48`, 'right driver the day before expiry', rng('driverCorrect12')],
  [`${S.errorForecast12.mean.toFixed(1)}%`, `forecast error vs ${S.errorEstimate12.mean.toFixed(1)}% for the estimate`, rng('errorForecast12', (x) => `${x}%`)],
  [`${pct(S.alertPrecision12.mean)}`, 'of alerts were real', `recall ${pct(S.alertRecall12.mean)}`],
  [`${S.rangeCovers12.mean.toFixed(0)}/48`, 'audits inside the P10–P90 range', rng('rangeCovers12')],
  [`${Math.round(S.medianLeadDays.mean)} days`, 'median warning before the audit (in-term changes)', rng('medianLeadDays')],
  [`${S.inTermCaught.mean.toFixed(1)}/${S.inTermShould.mean}`, 'in-term changes flagged before expiry', rng('inTermCaught')],
  [`${pct(S.auditSelectionForecast.mean)}`, 'of premium movement in the top quarter Tideline picks', `${pct(S.auditSelectionSize.mean)} by premium size`],
  [`${S.overtimeTideline.mean}`, 'false alarms on overtime-heavy books', `a naive payroll diff: ${S.overtimeNaive.mean} per book`],
].map(([b, s, r]) => `<div class="stat panel reveal"><b>${esc(b)}</b><span>${esc(s)}<br><span class="mono" style="color:var(--ink-mute)">${esc(r)}</span></span></div>`).join('');

const bar = (label, v, max, text, color) => `<div class="bar"><span>${esc(label)}</span><div class="track"><div class="fill" data-w="${(v / max) * 100}" style="--c:${color}"></div></div><b class="mono">${esc(text)}</b></div>`;
$('through').innerHTML = [['month 6', S.driverCorrect6.mean], ['month 9', S.driverCorrect9.mean], ['expiry', S.driverCorrect12.mean]].map(([l, v]) => bar(l, v, 48, `${v.toFixed(1)}/48`, '#9fd3c7')).join('');
$('select').innerHTML = [
  bar('Tideline rank', S.auditSelectionForecast.mean, 1, pct(S.auditSelectionForecast.mean), 'var(--sea)'),
  bar('premium size', S.auditSelectionSize.mean, 1, pct(S.auditSelectionSize.mean), 'var(--ink-mute)'),
  bar('random', 0.25, 1, '25%', 'rgba(17,32,30,.3)'),
].join('');
for (const f of document.querySelectorAll('.fill')) {
  const w = `${f.dataset.w}%`;
  if (reduced) f.style.width = w;
  else ScrollTrigger.create({ trigger: f, start: 'top 90%', once: true, onEnter: () => gsap.to(f, { width: w, duration: 1.3, ease: 'power3.out' }) });
}

const L = metrics.lead;
$('split').innerHTML = `On the demo book, ${L.caughtBeforeExpiry} of ${L.shouldAlert} in-term changes (growth, new operations, uninsured subcontractors, return premium) were flagged before expiry, a median ${L.medianDaysBeforeAudit} days before the audit. Separately, ${L.atBinding.caughtAtBinding} of ${L.atBinding.policies} misclassified accounts were flagged at binding, because Classification already disagreed with the application; that part is a pricing call on day one, not a mid-term catch.`;
$('overtime').innerHTML = `Pay-as-you-go reports show gross wages, but audits exclude the premium part of overtime. Projecting gross payroll raised a false alarm on ${S.overtimeNaive.mean} overtime-heavy account per book; Tideline, applying the exclusion, raised ${S.overtimeTideline.mean}.`;
$('llm').innerHTML = `Honestly: not much on this data. Reading class of work from text, a model (${esc(metrics.meta.llm.model === 'none' ? 'answers replayed from the cached run' : `${metrics.meta.llm.provider} ${metrics.meta.llm.model}`)}) plus the keyword backup found the true class in ${pct(metrics.reading.recall)} of texts, against about ${pct(S.readingRecall.mean)} for keywords alone. The backup can only add codes, so this can't come out worse by construction. Driver accuracy was the same either way. The model's bigger job is the underwriter note, and every citation in it is checked.`;
$('match').innerHTML = `${metrics.matching.correct} of ${metrics.matching.autoMatched} automatic matches on the demo book were right, with ${metrics.matching.sentToReview} sent to review; across the unseen books precision averaged ${(S.matchingPrecision.mean * 100).toFixed(1)}%. Each book plants look-alike businesses (same trade, similar name, sometimes the same city) that must not be attached.`;

const auditBy = new Map();
await Promise.all(book.policies.map(async (p) => auditBy.set(p.id, await getJson(`/data/policies/${p.id}.json`))));
$('truth').innerHTML = book.policies.map((p) => {
  const t = truth[p.id]; const d = auditBy.get(p.id); const ok = t.expectedDriver === p.finalDriver;
  return `<tr><td><b>${esc(p.insured)}</b> <span class="mono" style="color:var(--ink-mute)">${p.id}</span></td><td class="mono">${esc(t.scenario.replace(/_/g, ' '))}</td><td>${esc(DRIVER[p.finalDriver])}</td><td class="${ok ? 'ok' : 'miss'}">${ok ? '✓' : '✗'}</td><td class="mono">${money(d.finalForecast.p50)}</td><td class="mono c-kelp">${money(d.audit.premium)}</td></tr>`;
}).join('');

surfacing(); // observe the cards added above
