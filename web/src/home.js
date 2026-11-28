import { boot, DRIVER, esc, gauge, getJson, gsap, kmoney, money, reduced, ScrollTrigger } from './common.js';

boot();

const [story, held] = await Promise.all([getJson('/api/v1/story'), getJson('/data/heldout.json')]);
const $ = (id) => document.getElementById(id);
const monthLabel = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const alertIdx = Math.max(0, story.series.findIndex((s) => s.driver !== 'none'));
const atAlert = story.series[alertIdx];

// ---------- copy from real data ----------
$('s-name').textContent = story.insured;
$('s-est').textContent = money(story.estimate);
$('s-est2').textContent = money(story.estimate);
const opening = story.signals.find((s) => s.kind === 'website_change');
if (opening) $('s-q0').innerHTML = `${esc(opening.label)}<small>services page, ${opening.observedAt} · read as ${opening.code}</small>`;
$('s-q1').innerHTML = story.signals.filter((s) => s.code === '5551').slice(0, 3).map((s) => `<div class="quote">${esc(s.label)}<small>${s.kind.replace('_', ' ')}, ${s.observedAt} · read as ${s.code}</small></div>`).join('');
$('s-p50').textContent = money(atAlert.p50);
$('s-range').textContent = `${money(atAlert.p10)} to ${money(atAlert.p90)}`;
// The note in chapter three is written live by the model for the alert month.
$('s-note').innerHTML = '<span class="mono">Writing the note: live call to the model…</span>';
fetch(`/api/v1/policies/${story.policyId}/explain?asOf=${atAlert.asOf}`).then((r) => r.json()).then((n) => {
  const note = n.summary ? n : n.fallback;
  if (!note) return;
  $('s-note').innerHTML = `${esc(note.summary).replace(/\[(E\d+)\]/g, '<span class="cite">$1</span>')}<small class="mono" style="display:block;margin-top:8px;color:var(--ink-mute)">${note.method === 'llm' ? `written just now by ${esc(note.model)} in ${note.ms} ms` : 'template note (model busy)'}</small>`;
});
$('s-audit').textContent = money(story.audit);
const leadDays = Math.round((Date.parse(story.auditAt) - Date.parse(story.firstAlert)) / 86_400_000);
$('s-lead').textContent = `${leadDays} days`;
$('f-est').textContent = kmoney(story.estimate);
$('f-fc').textContent = kmoney(atAlert.p50);
$('f-aud').textContent = kmoney(story.audit);

const S = held.summary;
$('stats').innerHTML = [
  [`${S.driverCorrect12.mean.toFixed(1)}/48`, `policies with the right driver at expiry (range ${S.driverCorrect12.min} to ${S.driverCorrect12.max})`],
  [`${S.errorForecast12.mean.toFixed(1)}%`, `forecast error at expiry, against ${S.errorEstimate12.mean.toFixed(1)}% for the estimate the carrier holds`],
  [`${Math.round(S.medianLeadDays.mean)} days`, `median warning before the audit, for changes that happened mid-term`],
  [`${Math.round(S.auditSelectionForecast.mean * 100)}%`, `of premium movement found by auditing the top quarter Tideline picks (${Math.round(S.auditSelectionSize.mean * 100)}% by premium size)`],
].map(([b, s]) => `<div class="stat reveal"><b class="countup" data-to="${esc(b)}">${esc(b)}</b><span>${esc(s)}</span></div>`).join('');
for (const el of document.querySelectorAll('.reveal:not(.in)')) new IntersectionObserver(([e], o) => { if (e.isIntersecting) { el.classList.add('in'); o.disconnect(); } }).observe(el);

// Count the stats up as they scroll in.
for (const el of document.querySelectorAll('.countup')) {
  const m = el.dataset.to.match(/^([^0-9]*)([0-9.]+)(.*)$/);
  if (!m || reduced) continue;
  const end = parseFloat(m[2]); const dec = (m[2].split('.')[1] ?? '').length; const o = { v: 0 };
  ScrollTrigger.create({ trigger: el, start: 'top 85%', once: true, onEnter: () => gsap.to(o, { v: end, duration: 1.6, ease: 'power2.out', onUpdate: () => (el.textContent = `${m[1]}${o.v.toFixed(dec)}${m[3]}`) }) });
}

// ---------- the scene ----------
const canvas = $('world');
const { createScene } = await import('./scene.js');
const scene = createScene(canvas, story);
requestAnimationFrame(() => canvas.classList.add('ready'));
gauge.read = (y) => `gauge ${kmoney(scene.readAt(y))}`;

const hud = { name: $('hud-name'), month: $('hud-month'), est: $('hud-est'), p50: $('hud-p50'), range: $('hud-range'), driver: $('hud-driver') };
hud.name.textContent = `${story.insured}, ${story.city} · ${story.policyId}`;
hud.est.textContent = money(story.estimate);

// Labels for buoys as they land.
const labels = story.signals.map((s) => {
  const el = document.createElement('div');
  el.className = 'signal-label';
  el.style.setProperty('--kind', { job_posting: '#e2552b', permit: '#f0a63a', website_change: '#9fd3c7', headcount: '#f7f4ec' }[s.kind] ?? '#e2552b');
  el.textContent = s.label.length > 46 ? `${s.label.slice(0, 44)}…` : s.label;
  document.body.append(el);
  return el;
});

let lastShown = -1;
function updateHud() {
  const m = scene.store.month;
  const i = Math.min(story.series.length - 1, Math.floor(m));
  const row = story.series[i];
  if (i !== lastShown) {
    lastShown = i;
    hud.month.textContent = `${i + 1} of ${story.series.length} · ${monthLabel(row.asOf)}`;
    const recede = scene.store.recede > 0.4;
    hud.p50.textContent = recede ? money(story.audit) : money(row.p50);
    hud.range.textContent = recede ? '(audit result)' : `(${kmoney(row.p10)}–${kmoney(row.p90)})`;
    hud.driver.innerHTML = row.driver !== 'none' ? `<span class="up">▲ ${DRIVER[row.driver]}</span>` : '';
  }
  // Labels belong to the story; in the hero they would sit on the copy.
  const inView = window.scrollY > innerHeight * 0.6 && window.scrollY < innerHeight * 4.6;
  scene.buoys.forEach((b, k) => {
    const p = scene.buoyScreen(k);
    const show = p && inView && scene.store.recede < 0.5 && m - b.month < 2.5 && m >= b.month;
    labels[k].classList.toggle('on', !!show);
    if (p) { labels[k].style.left = `${p.x}px`; labels[k].style.top = `${p.y}px`; }
  });
  requestAnimationFrame(updateHud);
}
requestAnimationFrame(updateHud);

// Hero: autoplay the policy year in a slow loop until the story takes over.
const last = story.series.length - 1;
const auto = reduced ? null : gsap.timeline({ repeat: -1, repeatDelay: 1.2 })
  .set(scene.store, { month: 0, recede: 0 })
  .to(scene.store, { month: last, duration: 13, ease: 'none' })
  .to(scene.store, { recede: 1, duration: 2.2, ease: 'power2.inOut' }, '+=0.6')
  .to({}, { duration: 2.4 });
if (reduced) Object.assign(scene.store, { month: alertIdx, recede: 0 });

// Story: one scrubbed timeline drives the same store through the chapters.
const chapters = [...document.querySelectorAll('.chapter')];
const story_tl = gsap.timeline({ paused: true });
chapters.forEach((ch, k) => {
  const month = Number(ch.dataset.month);
  story_tl.to(scene.store, { month: Math.min(last, month), recede: ch.dataset.recede ? 1 : 0, swell: k === 2 ? 0.9 : 0.1, duration: 1, ease: 'power1.inOut' });
});
ScrollTrigger.create({
  trigger: '#story',
  start: 'top 80%',
  end: 'bottom bottom',
  scrub: 0.8,
  onEnter: () => auto?.pause(),
  onEnterBack: () => auto?.pause(),
  onLeaveBack: () => { if (auto) { gsap.to(scene.store, { month: 0, recede: 0, swell: 0, duration: 0.8, onComplete: () => auto.restart() }); } },
  onUpdate: (self) => { if (!reduced) story_tl.progress(self.progress); },
});

// Stop rendering when the world is fully covered.
ScrollTrigger.create({ trigger: '.solid', start: 'top top', onEnter: () => scene.stop(), onLeaveBack: () => scene.start() });
