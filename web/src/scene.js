/* eslint-disable */
// The harbour wall. Water height = a real policy's forecast audit premium, month by month.
// The painted line = what the business declared. Buoys = the in-term signals Tideline used.
// When the audit comes, the tide goes out and leaves a tideline where the audit landed.
import * as THREE from 'three';

const SEA = new THREE.Color('#174b47');
const SEA_DEEP = new THREE.Color('#0a2826');
const SEA_HI = new THREE.Color('#3f8b80');
const KIND = { job_posting: '#e2552b', permit: '#f0a63a', website_change: '#9fd3c7', headcount: '#f7f4ec', payroll_report: '#3a6fa1', submission: '#c3b9a3', endorsement: '#f7f4ec', coi_on_file: '#5c7a33' };

const NOISE = /* glsl */ `
float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x), u.y); }
float fbm(vec2 p){ float v=0., a=.5; for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.03; a*=.5; } return v; }
`;

const WAVES = /* glsl */ `
float waveH(vec2 p, float t, float swell){
  float h = sin(p.x*.55 + t*1.1)*.10 + sin(p.y*.8 - t*1.4 + p.x*.2)*.08
          + sin((p.x+p.y)*1.7 + t*2.3)*.035 + sin(p.x*3.1 - t*3.0)*.012;
  return h * (1. + swell);
}
`;

export function createScene(canvas, data) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  let dpr = Math.min(window.devicePixelRatio, 1.5);
  renderer.setPixelRatio(dpr);
  renderer.setClearColor('#c3b9a3');
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  const back = new THREE.Scene();
  const front = new THREE.Scene();
  const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });

  // ---- premium -> world height ----
  const series = data.series;
  const est = data.estimate;
  const lo = Math.min(est, ...series.map((s) => s.p10)) * 0.82;
  const hi = Math.max(data.audit ?? 0, ...series.map((s) => s.p90)) * 1.06;
  const Y0 = -2.2, Y1 = 3.0;
  const yOf = (premium) => Y0 + ((premium - lo) / (hi - lo)) * (Y1 - Y0);
  const premiumOf = (y) => lo + ((y - Y0) / (Y1 - Y0)) * (hi - lo);
  const declaredY = yOf(est);

  // ---- the wall ----
  const paint = document.createElement('canvas');
  paint.width = 2048; paint.height = 1024;
  const paintTex = new THREE.CanvasTexture(paint);
  paintTex.colorSpace = THREE.SRGBColorSpace;
  const WALL = { w: 64, h: 34, cy: 2 };
  const wallU = {
    uTime: { value: 0 }, uLevel: { value: declaredY }, uHigh: { value: declaredY }, uTide: { value: -99 }, uTideOn: { value: 0 },
    uBandLo: { value: 0 }, uBandHi: { value: 0 }, uBandOn: { value: 0 }, uPaint: { value: paintTex }, uWall: { value: new THREE.Vector3(WALL.w, WALL.h, WALL.cy) },
  };
  const wall = new THREE.Mesh(
    new THREE.PlaneGeometry(WALL.w, WALL.h),
    new THREE.ShaderMaterial({
      uniforms: wallU,
      vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: NOISE + /* glsl */ `
        uniform float uTime, uLevel, uHigh, uTide, uTideOn, uBandLo, uBandHi, uBandOn; uniform sampler2D uPaint; uniform vec3 uWall;
        varying vec3 vW;
        void main(){
          vec2 p = vW.xy / vec2(2.6, 1.15);
          float row = floor(p.y);
          p.x += mod(row, 2.) * .5;
          vec2 cell = fract(p), id = floor(p);
          float mortar = smoothstep(.0, .035, cell.x) * smoothstep(1., .965, cell.x) * smoothstep(.0, .07, cell.y) * smoothstep(1., .93, cell.y);
          float tint = hash(id) * .12 - .06;
          float grain = fbm(vW.xy * 3.1) * .22 + fbm(vW.xy * .45 + id) * .18;
          vec3 stone = vec3(.765, .725, .64) * (1. + tint) * (.86 + grain);
          vec3 col = mix(vec3(.43, .41, .36), stone, mortar);
          // wet stone up to the highest water so far, darkest just above the surface
          float wet = smoothstep(uHigh + .25, uHigh - .1, vW.y);
          col = mix(col, col * vec3(.62, .64, .6), wet * .75);
          // forecast range: a hatched band on the wall
          float band = step(uBandLo, vW.y) * step(vW.y, uBandHi);
          float hatch = step(.55, fract((vW.x + vW.y) * 3.2));
          col = mix(col, vec3(.09, .29, .28), band * uBandOn * (.18 + .22 * hatch));
          // tideline: the mark the audit leaves (kelp and silt)
          float t = abs(vW.y - uTide + (fbm(vW.xy * vec2(1.4, 6.)) - .5) * .12);
          float tl = smoothstep(.16, .02, t) * uTideOn;
          col = mix(col, vec3(.25, .3, .14) * (.8 + .4 * fbm(vW.xy * 8.)), tl * .9);
          // paint (declared line, stencils), worn by the weather
          vec2 uv = vec2((vW.x + uWall.x * .5) / uWall.x, (vW.y - uWall.z + uWall.y * .5) / uWall.y);
          vec4 pt = texture2D(uPaint, uv);
          float wear = smoothstep(.25, .6, fbm(vW.xy * 9.) + .25);
          col = mix(col, pt.rgb * mix(1., .78, wet), pt.a * wear * mortar * .95 + pt.a * wear * (1. - mortar) * .6);
          // under water: green cast and moving caustics
          float under = smoothstep(uLevel + .02, uLevel - .25, vW.y);
          vec2 cp = vW.xy * .9 + vec2(uTime * .15, -uTime * .2);
          float ca = pow(abs(sin(fbm(cp) * 9. + uTime)), 6.) * smoothstep(uLevel - 6., uLevel, vW.y);
          col = mix(col, col * vec3(.38, .62, .58), under * .8) + under * ca * vec3(.3, .45, .4);
          gl_FragColor = vec4(col, 1.);
          #include <colorspace_fragment>
        }`,
    }),
  );
  wall.position.set(0, WALL.cy, 0);
  back.add(wall);

  // ---- tide gauge staff (premium in dollars) ----
  const staffCanvas = document.createElement('canvas');
  staffCanvas.width = 256; staffCanvas.height = 2048;
  const staffTex = new THREE.CanvasTexture(staffCanvas);
  staffTex.colorSpace = THREE.SRGBColorSpace;
  const STAFF_H = (Y1 - Y0) + 3.2;
  const staff = new THREE.Mesh(new THREE.PlaneGeometry(1.25, STAFF_H), new THREE.MeshBasicMaterial({ map: staffTex }));
  staff.position.set(8, (Y0 + Y1) / 2, 0.06);
  back.add(staff);
  const staffYtoPx = (y) => (1 - (y - (staff.position.y - STAFF_H / 2)) / STAFF_H) * staffCanvas.height;
  function drawStaff() {
    const g = staffCanvas.getContext('2d');
    g.fillStyle = '#f7f4ec'; g.fillRect(0, 0, 256, 2048);
    const step = niceStep((hi - lo) / 7);
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const yy = staffYtoPx(yOf(v));
      // the classic E-shaped tide board marks
      g.fillStyle = '#11201e';
      for (let k = 0; k < 5; k++) g.fillRect(k % 2 ? 0 : 0, yy - k * ((staffYtoPx(yOf(v)) - staffYtoPx(yOf(v + step))) / 10) - 6, k % 2 ? 70 : 120, 10);
      g.fillStyle = '#e2552b'; g.font = '700 46px "Space Mono", monospace'; g.textAlign = 'right';
      g.fillText(`$${Math.round(v / 1000)}k`, 246, yy + 16);
    }
    g.fillStyle = '#11201e'; g.fillRect(0, 0, 8, 2048);
    staffTex.needsUpdate = true;
  }

  // ---- water ----
  const waterU = {
    uTime: { value: 0 }, uSwell: { value: 0 }, uBack: { value: rt.texture }, uRes: { value: new THREE.Vector2(1, 1) },
    uSea: { value: SEA }, uDeep: { value: SEA_DEEP }, uHi: { value: SEA_HI }, uCam: { value: new THREE.Vector3() },
  };
  const waterGeo = new THREE.PlaneGeometry(WALL.w, 40, 220, 120);
  waterGeo.rotateX(-Math.PI / 2);
  waterGeo.translate(0, 0, 20);
  const water = new THREE.Mesh(waterGeo, new THREE.ShaderMaterial({
    uniforms: waterU,
    vertexShader: WAVES + /* glsl */ `
      uniform float uTime, uSwell; varying vec3 vW; varying vec3 vN; varying float vH;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.);
        float h = waveH(w.xz, uTime, uSwell);
        float e = .05;
        float hx = waveH(w.xz + vec2(e, 0.), uTime, uSwell), hz = waveH(w.xz + vec2(0., e), uTime, uSwell);
        vN = normalize(vec3(h - hx, e, h - hz));
        w.y += h; vH = h; vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: NOISE + /* glsl */ `
      uniform sampler2D uBack; uniform vec2 uRes; uniform vec3 uSea, uDeep, uHi, uCam; uniform float uTime;
      varying vec3 vW; varying vec3 vN; varying float vH;
      void main(){
        vec3 V = normalize(uCam - vW);
        vec2 suv = gl_FragCoord.xy / uRes;
        float near = exp(-vW.z * .32);
        vec2 off = vN.xz * (.045 + .03 * near);
        vec3 seen = texture2D(uBack, clamp(suv + off, .001, .999)).rgb;
        vec3 sea = mix(uHi, uDeep, smoothstep(0., 14., vW.z));
        vec3 col = mix(sea * .9, seen * vec3(.5, .78, .74), near * .82);
        float fres = pow(1. - max(dot(vN, V), 0.), 3.);
        col = mix(col, vec3(.86, .9, .86), fres * .45);
        vec3 L = normalize(vec3(-.4, .8, .45));
        col += pow(max(dot(reflect(-L, vN), V), 0.), 90.) * .55;
        float foamN = fbm(vW.xz * vec2(2.2, 4.) + vec2(uTime * .3, 0.));
        float atWall = smoothstep(1.1, 0., vW.z) * smoothstep(.35, .7, foamN + .2);
        float crest = smoothstep(.13, .19, vH) * smoothstep(.45, .7, foamN);
        col = mix(col, vec3(.95, .95, .91), clamp(atWall * .9 + crest * .6, 0., 1.));
        gl_FragColor = vec4(col, 1.);
        #include <colorspace_fragment>
      }`,
  }));
  front.add(water);

  // ---- foam and spray: GPU particles along the waterline ----
  const FOAM = 6000, MOTES = 2400;
  const fpos = new Float32Array(FOAM * 3), fseed = new Float32Array(FOAM);
  for (let i = 0; i < FOAM; i++) { fpos[i * 3] = (Math.random() - 0.5) * WALL.w; fpos[i * 3 + 2] = Math.pow(Math.random(), 2.2) * 2.4; fseed[i] = Math.random(); }
  const foamGeo = new THREE.BufferGeometry();
  foamGeo.setAttribute('position', new THREE.BufferAttribute(fpos, 3));
  foamGeo.setAttribute('aSeed', new THREE.BufferAttribute(fseed, 1));
  const foamU = { uTime: { value: 0 }, uLevel: { value: declaredY }, uSwell: { value: 0 }, uPx: { value: dpr } };
  const foam = new THREE.Points(foamGeo, new THREE.ShaderMaterial({
    uniforms: foamU, transparent: true, depthWrite: false,
    vertexShader: WAVES + /* glsl */ `
      uniform float uTime, uLevel, uSwell, uPx; attribute float aSeed; varying float vA;
      void main(){
        vec3 p = position;
        p.x += sin(uTime * .4 + aSeed * 30.) * .35;
        float lift = max(0., sin(uTime * (1.5 + aSeed) + aSeed * 50.)) * .22 * (1. - p.z / 2.4);
        p.y = uLevel + waveH(p.xz, uTime, uSwell) + .03 + lift;
        vec4 mv = viewMatrix * modelMatrix * vec4(p, 1.);
        gl_PointSize = (2. + aSeed * 3.5) * uPx * (16. / -mv.z);
        vA = (.35 + .5 * aSeed) * (1. - p.z / 2.6);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - .5); if (d > .5) discard; gl_FragColor = vec4(.96, .96, .92, vA * smoothstep(.5, .1, d)); }`,
  }));
  front.add(foam);
  const mpos = new Float32Array(MOTES * 3), mseed = new Float32Array(MOTES);
  for (let i = 0; i < MOTES; i++) { mpos[i * 3] = (Math.random() - 0.5) * 50; mpos[i * 3 + 1] = Math.random() * 7; mpos[i * 3 + 2] = Math.random() * 14; mseed[i] = Math.random(); }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(mpos, 3));
  moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(mseed, 1));
  const moteU = { uTime: { value: 0 }, uLevel: { value: declaredY }, uPx: { value: dpr } };
  front.add(new THREE.Points(moteGeo, new THREE.ShaderMaterial({
    uniforms: moteU, transparent: true, depthWrite: false,
    vertexShader: `uniform float uTime, uLevel, uPx; attribute float aSeed; varying float vA;
      void main(){ vec3 p = position; p.y = uLevel + .3 + mod(p.y + uTime * (.08 + aSeed * .12), 7.); p.x += sin(uTime * .2 + aSeed * 40.) * .8;
        vec4 mv = viewMatrix * vec4(p, 1.); gl_PointSize = (1. + aSeed * 2.) * uPx * (14. / -mv.z); vA = .25 * (1. - (p.y - uLevel) / 7.3);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - .5); if (d > .5) discard; gl_FragColor = vec4(.97, .96, .9, vA); }`,
  })));

  // ---- signal buoys ----
  const buoys = data.signals.map((s, i) => {
    const g = new THREE.Group();
    const color = new THREE.Color(KIND[s.kind] ?? '#e2552b');
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.42, 18), new THREE.MeshStandardMaterial({ color, roughness: 0.55 }));
    const top = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.3, 18), new THREE.MeshStandardMaterial({ color: '#11201e', roughness: 0.6 }));
    top.position.y = 0.36;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.205, 0.08, 18), new THREE.MeshStandardMaterial({ color: '#f7f4ec' }));
    g.add(body, top, band);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.26, 40), new THREE.MeshBasicMaterial({ color: '#f2f1e9', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    front.add(g, ring);
    // Spread between the copy and the gauge staff, near the wall.
    const x = 0.2 + (i % 5) * 1.35 + (i > 4 ? 0.6 : 0);
    const z = 1.4 + (i % 3) * 1.1 + (i > 4 ? 0.8 : 0);
    return { s, g, ring, x, z, color: KIND[s.kind] ?? '#e2552b', arrived: -1, month: s.month };
  });
  front.add(new THREE.HemisphereLight('#fffaf0', '#2b4a46', 1.4));
  const sun = new THREE.DirectionalLight('#fff4e0', 1.6);
  sun.position.set(-6, 10, 8);
  front.add(sun);

  // ---- state driven by the page (autoplay or scroll) ----
  const store = { month: 0, recede: 0, band: 1, swell: 0, focusSignal: -1 };
  const live = { level: declaredY, high: declaredY, lo: declaredY, hiB: declaredY, tideOn: 0 };
  const lastMonth = series.length - 1;
  const auditMonth = data.auditMonth ?? lastMonth;

  function frameAt(m) {
    const i = Math.max(0, Math.min(lastMonth, Math.floor(m)));
    const j = Math.min(lastMonth, i + 1);
    const f = Math.min(1, Math.max(0, m - i));
    const a = series[i], b = series[j];
    return { p10: a.p10 + (b.p10 - a.p10) * f, p50: a.p50 + (b.p50 - a.p50) * f, p90: a.p90 + (b.p90 - a.p90) * f, row: a };
  }

  let W = 1, H = 1;
  function layout() {
    W = canvas.clientWidth; H = canvas.clientHeight;
    renderer.setSize(W, H, false);
    const px = renderer.getDrawingBufferSize(new THREE.Vector2());
    rt.setSize(px.x, px.y);
    waterU.uRes.value.copy(px);
    camera.aspect = W / H;
    const portrait = W < H;
    camera.fov = portrait ? 52 : 38;
    // Look up at the wall so the waterline sits in the lower third, under the copy.
    camera.position.set(0, portrait ? 6.6 : 5.4, portrait ? 21 : 17.5);
    camera.lookAt(0, portrait ? 3.6 : 3.4, 0);
    camera.updateProjectionMatrix();
    // staff on the right third, painted lines span the wall
    const right = screenToWall(portrait ? 0.86 : 0.83, 0.5);
    staff.position.x = right.x;
    drawPaint();
    drawStaff();
  }

  const ray = new THREE.Raycaster();
  const plane0 = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  function screenToWall(sx, sy) {
    ray.setFromCamera(new THREE.Vector2(sx * 2 - 1, -(sy * 2 - 1)), camera);
    const hit = new THREE.Vector3();
    ray.ray.intersectPlane(plane0, hit);
    return hit;
  }
  function project(v) {
    const p = v.clone().project(camera);
    return { x: (p.x * 0.5 + 0.5) * W, y: (-p.y * 0.5 + 0.5) * H };
  }

  function drawPaint() {
    const g = paint.getContext('2d');
    g.clearRect(0, 0, paint.width, paint.height);
    const toPx = (x, y) => [((x + WALL.w / 2) / WALL.w) * paint.width, (1 - (y - WALL.cy + WALL.h / 2) / WALL.h) * paint.height];
    const [, ly] = toPx(0, declaredY);
    g.fillStyle = '#f7f4ec';
    g.fillRect(0, ly - 5, paint.width, 10);
    const left = screenToWall(innerWidth < 640 ? 0.06 : 0.47, 0.5);
    const [lx] = toPx(left.x, 0);
    g.font = '400 22px "Saira Stencil One", sans-serif';
    g.fillText(`DECLARED  ${moneyK(est)}`, lx, ly - 14);
    // The second headline line is painted on the wall under the declared line: you read it through the water.
    const [, ty] = toPx(0, declaredY - 0.55);
    const size = Math.max(70, Math.min(150, (innerWidth / 1440) * 150));
    g.font = `400 ${size}px "Saira Stencil One", sans-serif`;
    g.textBaseline = 'top';
    g.fillText(data.paintLine, lx, ty);
    g.textBaseline = 'alphabetic';
    paintTex.needsUpdate = true;
  }

  // ---- adaptive quality ----
  let avg = 16, lastT = performance.now();
  let running = true;
  const clock = new THREE.Timer();
  const tmp = new THREE.Vector3();

  function render() {
    if (!running) return;
    clock.update();
    const t = clock.getElapsed();
    const now = performance.now();
    avg = avg * 0.95 + (now - lastT) * 0.05; lastT = now;
    if (avg > 24 && dpr > 1) { dpr = Math.max(1, dpr - 0.25); renderer.setPixelRatio(dpr); layout(); avg = 16; }

    const fr = frameAt(store.month);
    const recede = store.recede;
    const targetLevel = yOf(fr.p50) * (1 - recede) + (Y0 - 0.6) * recede;
    live.level += (targetLevel - live.level) * 0.06;
    live.high = Math.max(live.high, live.level);
    live.lo += (yOf(fr.p10) - live.lo) * 0.08;
    live.hiB += (yOf(fr.p90) - live.hiB) * 0.08;
    live.tideOn += ((recede > 0.4 ? 1 : 0) - live.tideOn) * 0.05;

    wallU.uTime.value = t; wallU.uLevel.value = live.level; wallU.uHigh.value = live.high;
    wallU.uBandLo.value = live.lo; wallU.uBandHi.value = live.hiB; wallU.uBandOn.value = store.band * (1 - recede);
    wallU.uTide.value = data.audit ? yOf(data.audit) : -99; wallU.uTideOn.value = live.tideOn;
    waterU.uTime.value = t; waterU.uSwell.value = store.swell; waterU.uCam.value.copy(camera.position);
    foamU.uTime.value = t; foamU.uLevel.value = live.level; foamU.uSwell.value = store.swell;
    moteU.uTime.value = t; moteU.uLevel.value = live.level;
    water.position.y = live.level;

    for (const b of buoys) {
      const due = store.month >= b.month;
      if (due && b.arrived < 0) b.arrived = t;
      if (!due) b.arrived = -1;
      const age = b.arrived < 0 ? -1 : t - b.arrived;
      const drop = age < 0 ? 6 : Math.max(0, 6 - age * 9);
      const bob = Math.sin(t * 1.6 + b.x) * 0.06;
      b.g.position.set(b.x, live.level + 0.1 + drop + bob, b.z);
      b.g.rotation.z = Math.sin(t * 1.1 + b.z) * 0.12;
      b.g.visible = age >= 0 && recede < 0.9;
      const ra = age < 0 ? 0 : Math.max(0, 1 - age / 1.6);
      b.ring.position.set(b.x, live.level + 0.04, b.z);
      b.ring.scale.setScalar(1 + (1 - ra) * 7);
      b.ring.material.opacity = age > 0.6 ? ra * 0.8 : 0;
    }

    renderer.setRenderTarget(rt);
    renderer.render(back, camera);
    renderer.setRenderTarget(null);
    renderer.autoClear = true;
    renderer.render(back, camera);
    renderer.autoClear = false;
    renderer.render(front, camera);
    requestAnimationFrame(render);
  }

  layout();
  addEventListener('resize', layout);
  // The stencil webfont is drawn into canvas textures: redraw once it has loaded.
  document.fonts?.ready.then(() => { drawPaint(); drawStaff(); });
  requestAnimationFrame(render);

  return {
    store,
    frameAt,
    yOf,
    stop() { running = false; },
    start() { if (!running) { running = true; requestAnimationFrame(render); } },
    /** Screen y of the declared line (for the HTML headline). */
    declaredScreenY: () => project(tmp.set(0, declaredY, 0)).y,
    waterScreenY: () => project(tmp.set(0, live.level, 0)).y,
    /** Gauge reading at a screen y, for the sounding cursor. */
    readAt(clientY) {
      ray.setFromCamera(new THREE.Vector2(0, -(clientY / H) * 2 + 1), camera);
      const hit = new THREE.Vector3();
      ray.ray.intersectPlane(plane0, hit);
      return premiumOf(hit.y);
    },
    buoyScreen: (i) => { const b = buoys[i]; return b && b.arrived >= 0 ? project(b.g.position.clone().add(new THREE.Vector3(0, 0.75, 0))) : null; },
    buoys,
  };
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * p) return m * p;
  return 10 * p;
}
function moneyK(n) { return `$${(n / 1000).toFixed(1)}K`; }
