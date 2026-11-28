import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { REPO } from './site.config.js';
import './styles.css';

gsap.registerPlugin(ScrollTrigger);
export { gsap, ScrollTrigger };

export const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const fine = window.matchMedia('(pointer: fine)').matches;

const PAGES = [
  { href: '/', label: 'Story' },
  { href: '/desk/', label: 'Desk' },
  { href: '/how/', label: 'How it works' },
  { href: '/proof/', label: 'Proof' },
];

const MARK = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="3" width="26" height="26" fill="#11201e"/><path d="M3 18c4-3 7 3 13 0s9 3 13 0v11H3z" fill="#3f8b80"/><path d="M7 11h18" stroke="#f7f4ec" stroke-width="2.4"/><path d="M9 7v8M13 9v4M17 7v8M21 9v4" stroke="#f7f4ec" stroke-width="1.2"/></svg>`;
const GH = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`;

export function mountChrome() {
  const here = location.pathname.replace(/index\.html$/, '');
  const nav = document.createElement('header');
  nav.className = 'nav';
  nav.innerHTML = `<a class="brand" href="/" aria-label="Tideline home">${MARK}<span>Tideline</span></a>
    <nav class="nav-links" aria-label="Main">${PAGES.map((p) => `<a href="${p.href}"${p.href === here ? ' aria-current="page"' : ''}>${p.label}</a>`).join('')}
    <a class="gh" href="${REPO}" target="_blank" rel="noreferrer" aria-label="GitHub repository">${GH}</a></nav>`;
  document.body.prepend(nav);
  const foot = document.createElement('footer');
  foot.innerHTML = `<div class="wrap"><span>Tideline · audit nowcasting for workers' comp · built by Sudeep Gowda. All businesses, people and figures in the demo book are synthetic.</span><span><a href="${REPO}" target="_blank" rel="noreferrer">Source on GitHub</a></span></div>`;
  document.body.append(foot);
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 40);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

let lenis = null;
export function smoothScroll() {
  if (reduced) return null;
  lenis = new Lenis({ lerp: 0.1 });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  return lenis;
}

/* ---------- headlines: letters surface through a waterline ---------- */
export function surfacing(root = document) {
  for (const el of root.querySelectorAll('[data-surf]')) {
    if (el.dataset.split) continue;
    el.dataset.split = '1';
    el.setAttribute('aria-label', el.textContent.trim());
    let i = 0;
    const words = el.textContent.trim().split(/\s+/);
    el.textContent = '';
    el.classList.add('surf');
    words.forEach((word, wi) => {
      const w = document.createElement('span');
      w.className = 'w';
      w.setAttribute('aria-hidden', 'true');
      for (const ch of word) {
        const c = document.createElement('span');
        c.className = 'c';
        c.style.setProperty('--i', String(i++));
        c.textContent = ch;
        w.append(c);
      }
      el.append(w);
      if (wi < words.length - 1) el.append(' '); // spaces stay outside the masks
    });
  }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { threshold: 0.2 });
  for (const el of root.querySelectorAll('.surf:not(.in)')) io.observe(el);
  const rv = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); rv.unobserve(e.target); }
  }, { threshold: 0.12 });
  for (const el of root.querySelectorAll('.reveal')) rv.observe(el);
}

/* ---------- page transition: the tide floods in, the page changes, it ebbs ---------- */
function tideLayer() {
  let el = document.getElementById('tide');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'tide';
  el.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="water" fill="#0a2826"/><path class="foam" fill="none" stroke="#f2f1e9" stroke-width="0.6" vector-effect="non-scaling-stroke"/></svg><div class="dest"></div>`;
  document.body.append(el);
  return el;
}

function wavePath(level, t) {
  let top = '';
  for (let x = 0; x <= 100; x += 4) {
    const y = level + Math.sin(x * 0.11 + t * 6) * 2.2 + Math.sin(x * 0.23 - t * 9) * 1.1;
    top += `${x === 0 ? 'M' : 'L'}${x},${y.toFixed(2)} `;
  }
  return { water: `${top}L100,110 L0,110 Z`, foam: top };
}

function animateTide(from, to, ms, onMid) {
  const el = tideLayer();
  const water = el.querySelector('.water');
  const foam = el.querySelector('.foam');
  el.style.visibility = 'visible';
  return new Promise((resolve) => {
    const start = performance.now();
    let mid = false;
    const step = (now) => {
      const k = Math.min(1, (now - start) / ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      const p = wavePath(from + (to - from) * e, now / 1000);
      water.setAttribute('d', p.water);
      foam.setAttribute('d', p.foam);
      if (!mid && k > 0.5) { mid = true; onMid?.(); }
      if (k < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
}

export function pageTransitions() {
  const el = tideLayer();
  const dest = el.querySelector('.dest');
  if (sessionStorage.getItem('tide') && !reduced) {
    sessionStorage.removeItem('tide');
    animateTide(-12, 112, 900).then(() => (el.style.visibility = 'hidden'));
  }
  document.addEventListener('click', (ev) => {
    const a = ev.target.closest('a');
    if (!a || reduced || ev.metaKey || ev.ctrlKey || ev.shiftKey || a.target === '_blank') return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || url.pathname === location.pathname || url.hash) return;
    ev.preventDefault();
    const label = PAGES.find((p) => p.href === url.pathname)?.label ?? 'Tideline';
    dest.innerHTML = `${label}<small>sounding the next page</small>`;
    gsap.to(dest, { opacity: 1, duration: 0.3, delay: 0.35 });
    animateTide(112, -12, 750).then(() => {
      sessionStorage.setItem('tide', '1');
      location.href = url.href;
    });
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) { el.style.visibility = 'hidden'; dest.style.opacity = '0'; } });
}

/* ---------- pointer: a sounding line with a lead weight ---------- */
export const gauge = { read: null }; // a page can set gauge.read = (clientY) => label

export function soundingCursor() {
  if (!fine || reduced) return;
  document.body.classList.add('has-sounding');
  const el = document.createElement('div');
  el.id = 'sounding';
  el.innerHTML = `<svg aria-hidden="true"><path class="line" fill="none" stroke="#11201e" stroke-width="1.2"/><circle class="ring" r="0" fill="none" stroke="#174b47" stroke-width="1.5"/><path class="lead" fill="#11201e"/></svg><div class="read"></div>`;
  document.body.append(el);
  const line = el.querySelector('.line');
  const lead = el.querySelector('.lead');
  const ring = el.querySelector('.ring');
  const read = el.querySelector('.read');
  let px = innerWidth / 2, py = innerHeight / 2, ax = px, wx = px, wy = py, vx = 0, vy = 0, over = null, ringR = 0;
  addEventListener('pointermove', (e) => { px = e.clientX; py = e.clientY; over = e.target.closest('a, button, input, select, [data-sound]'); }, { passive: true });
  const tick = () => {
    // the anchor drifts along the top edge; the weight swings on a spring under it
    ax += (px - ax) * 0.06;
    vx = (vx + (px - wx) * 0.16) * 0.72;
    vy = (vy + (py - wy) * 0.22) * 0.66;
    wx += vx; wy += vy;
    const slack = over ? 26 : 0;
    const cx = (ax + wx) / 2 + slack * 0.6;
    const cy = wy * 0.55 + slack;
    line.setAttribute('d', `M${ax.toFixed(1)},0 Q${cx.toFixed(1)},${cy.toFixed(1)} ${wx.toFixed(1)},${(wy - 9).toFixed(1)}`);
    const s = over ? 0.65 : 1;
    lead.setAttribute('d', `M${wx},${wy - 9 * s} C${wx + 5 * s},${wy - 2 * s} ${wx + 4.5 * s},${wy + 6 * s} ${wx},${wy + 6 * s} C${wx - 4.5 * s},${wy + 6 * s} ${wx - 5 * s},${wy - 2 * s} ${wx},${wy - 9 * s} Z`);
    ringR += ((over ? 17 : 0) - ringR) * 0.2;
    ring.setAttribute('cx', String(wx)); ring.setAttribute('cy', String(wy)); ring.setAttribute('r', ringR.toFixed(1));
    const label = over ? (over.getAttribute('aria-label') || over.textContent || '').trim().split('\n')[0].slice(0, 26) : gauge.read?.(wy) ?? '';
    read.textContent = over ? `touch: ${label}` : label;
    read.style.display = read.textContent ? 'block' : 'none';
    read.style.left = `${wx}px`; read.style.top = `${wy}px`;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* ---------- press: a ring spreads like a drop on still water ---------- */
export function pressRings() {
  addEventListener('pointerdown', (e) => {
    if (reduced) return;
    for (let k = 0; k < 2; k++) {
      const r = document.createElement('div');
      r.className = 'press-ring';
      r.style.left = `${e.clientX}px`; r.style.top = `${e.clientY}px`;
      document.body.append(r);
      gsap.fromTo(r, { width: 4, height: 4, opacity: 0.9 }, { width: 90 + k * 50, height: 90 + k * 50, opacity: 0, duration: 0.9 + k * 0.3, delay: k * 0.12, ease: 'power2.out', onComplete: () => r.remove() });
    }
  });
}

export function magnetic() {
  if (!fine || reduced) return;
  for (const b of document.querySelectorAll('.btn, .gh')) {
    b.addEventListener('pointermove', (e) => {
      const r = b.getBoundingClientRect();
      gsap.to(b, { x: (e.clientX - r.left - r.width / 2) * 0.22, y: (e.clientY - r.top - r.height / 2) * 0.3, duration: 0.35, ease: 'power3.out' });
    });
    b.addEventListener('pointerleave', () => gsap.to(b, { x: 0, y: 0, duration: 0.6, ease: 'elastic.out(1, 0.45)' }));
  }
}

export function boot() {
  mountChrome();
  smoothScroll();
  pageTransitions();
  soundingCursor();
  pressRings();
  surfacing();
  magnetic();
}

export const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
export const kmoney = (n) => (Math.abs(n) >= 1000 ? `$${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : money(n));
export const DRIVER = {
  under_declaration: 'Under-declared payroll',
  misclassification: 'Misclassified payroll',
  new_operations: 'New operations',
  uninsured_subcontractors: 'Uninsured subcontractors',
  return_premium: 'Return premium owed',
  none: 'In line',
};
export async function getJson(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
