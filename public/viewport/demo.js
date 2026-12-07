/* The page's interactive demo of Viewport's Home, gallery and glass, plus the screenshot strip, the lightbox and the
   copy buttons. The stage is laid out in the TV's 1920×1080 design pixels and scaled to the frame, so its numbers match
   the launcher's layout. nowplaying.js adds VP.music (the generated song) and VP.np (the WebGL2 scene). */
"use strict";
window.VP = window.VP || {};

(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const frame = $("#demo-frame"), stage = $("#stage");

  const PAINTINGS = [
    ["01-hokusai-great-wave.jpg", "The Great Wave off Kanagawa — Hokusai", "Woodblock print, c. 1831"],
    ["02-monet-haystacks-end-of-summer.jpg", "Haystacks, End of Summer — Monet", "Giverny hayricks in morning light, 1891"],
    ["03-bierstadt-sierra-nevada.jpg", "Among the Sierra Nevada — Bierstadt", "Alpine lake and peaks at sunrise, 1868"],
    ["04-friedrich-moonrise-sea.jpg", "Moonrise over the Sea — Friedrich", "Watchers on the shore, 1822"],
    ["05-cole-voyage-old-age.jpg", "The Voyage of Life: Old Age", "Thomas Cole, 1842"],
  ].map(([f, title, line]) => ({ url: "wallpapers/" + f, title, line, lit: null }));

  /* ---------- Scale the 1920×1080 stage to the frame ---------- */
  function fit() {
    const w = frame.clientWidth;
    stage.style.transform = `scale(${w / 1920})`;
  }
  new ResizeObserver(fit).observe(frame);
  fit();

  /* ---------- Picture-lit colour: the glass rims and the gallery clock take their light from the picture ---------- */
  function sample(p) {
    return new Promise(res => {
      if (p.lit) return res(p);
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas"); c.width = 16; c.height = 9;
        const g = c.getContext("2d"); g.drawImage(img, 0, 0, 16, 9);
        const d = g.getImageData(0, 0, 16, 9).data;
        let r = 0, gg = 0, b = 0, n = 0, br = 0;
        for (let i = 0; i < d.length; i += 4) {
          const l = .2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2];
          const w = 1 + l / 64; // brighter pixels weigh more: a rim is lit by the light in the picture, not its shadows
          r += d[i] * w; gg += d[i + 1] * w; b += d[i + 2] * w; n += w; br += l;
        }
        r /= n; gg /= n; b /= n;
        // Lift toward white and keep some saturation, so a dark picture still gives a visible rim.
        const m = Math.max(r, gg, b) || 1, k = 235 / m;
        const lift = v => Math.round(Math.min(255, v * k * .7 + 255 * .3));
        p.lit = [lift(r), lift(gg), lift(b)];
        p.bright = br / (d.length / 4) / 255;
        res(p);
      };
      img.src = p.url;
    });
  }

  /* ---------- Clock and date, in the TV's style ---------- */
  const DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
  const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
  function tick() {
    const d = new Date(), hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    $("#home-clock").textContent = hm; $("#gclock").textContent = hm;
    $("#home-date").textContent = `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  }
  tick(); setInterval(tick, 5000);

  /* ---------- Day and Night ---------- */
  // The demo opens in Day, whose glass matches the page's colours; the Night button shows the warm Ember look.
  let night = false;
  function setLook(n) {
    night = n;
    stage.classList.toggle("night", n); stage.classList.toggle("day", !n);
    $("#look-btn").textContent = n ? "Night" : "Day";
  }
  setLook(night);

  /* ---------- The generated cover art, shared by the card, the gallery and Now playing ---------- */
  // The cover borrows the icon's view: a navy sky, the Earth's blue curve, and a pale sunrise on the horizon.
  function drawCover(c) {
    const g = c.getContext("2d"), s = c.width;
    const sky = g.createLinearGradient(0, 0, 0, s);
    sky.addColorStop(0, "#020148"); sky.addColorStop(.55, "#1a1478"); sky.addColorStop(1, "#3a2f9e");
    g.fillStyle = sky; g.fillRect(0, 0, s, s);
    for (let k = 0; k < 40; k++) {
      const x = (Math.sin(k * 91.7) * .5 + .5) * s, y = (Math.sin(k * 37.3) * .5 + .5) * s * .5;
      g.fillStyle = `rgba(230,226,255,${.3 + .5 * ((k * 7) % 10) / 10})`; g.fillRect(x, y, s / 240 + .5, s / 240 + .5);
    }
    const cx = s * .5, cy = s * 1.55, R = s * 1.02;
    const earth = g.createRadialGradient(cx, cy - R * .6, R * .2, cx, cy, R);
    earth.addColorStop(0, "#5aa0f0"); earth.addColorStop(.7, "#2f6fc4"); earth.addColorStop(1, "#0b2f86");
    g.fillStyle = earth; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(120,180,255,.9)"; g.lineWidth = s / 60; g.beginPath(); g.arc(cx, cy, R, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
    const sun = g.createRadialGradient(s * .6, cy - R, 0, s * .6, cy - R, s * .22);
    sun.addColorStop(0, "rgba(255,244,220,1)"); sun.addColorStop(.25, "rgba(255,228,185,.8)"); sun.addColorStop(1, "rgba(255,228,185,0)");
    g.fillStyle = sun; g.fillRect(0, 0, s, s);
    g.fillStyle = "rgba(242,240,255,.92)"; g.font = `500 ${s * .09}px Outfit, sans-serif`;
    g.fillText("SLOW TIDE", s * .07, s * .14);
  }
  document.fonts.ready.then(() => $$("canvas.cover").forEach(drawCover));

  /* ---------- Home wallpaper ---------- */
  let wallIdx = 1;
  function setWall(i) {
    wallIdx = i;
    const p = PAINTINGS[i];
    $("#home-wall").style.backgroundImage = `url("${p.url}")`;
    sample(p).then(q => stage.style.setProperty("--lit", q.lit.join(",")));
  }
  setWall(wallIdx);

  /* ---------- Focus on Home ---------- */
  const items = $$("#dock .tile, #dock .round");
  let zone = "dock", idx = 0, mode = "home";
  function paintFocus() {
    items.forEach((e, i) => e.classList.toggle("focus", zone === "dock" && i === idx));
    $("#np-card").classList.toggle("focus", zone === "card");
    const a = zone === "card" ? null : items[idx];
    $("#appname").textContent = a ? a.dataset.app : "Slow Tide";
    $("#appsub").innerHTML = a ? a.dataset.sub : "Press OK for <b>Now playing</b>";
    $("#uphint span").textContent = zone === "card" ? "GALLERY" : "NOW PLAYING";
  }
  paintFocus();

  let toastT;
  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("on");
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 2200);
  }

  /* ---------- Gallery, with the lens dissolve and the light band ---------- */
  let gi = 0, lensBusy = false;
  function showArt(i) {
    const p = PAINTINGS[i];
    $("#art-a").style.backgroundImage = `url("${p.url}")`;
    $("#gtitle").textContent = p.title; $("#gline").textContent = p.line;
    sample(p).then(q => stage.style.setProperty("--tint", q.lit.join(",")));
  }
  showArt(gi);
  PAINTINGS.forEach(p => { new Image().src = p.url; });

  // The next picture opens inside a growing circle; a glass lens rides its edge and bends what is under it.
  function lensTo(dir) {
    if (lensBusy) return;
    lensBusy = true;
    const next = (gi + dir + PAINTINGS.length) % PAINTINGS.length, p = PAINTINGS[next];
    const b = $("#art-b"), cap = $(".gcap");
    b.style.backgroundImage = `url("${p.url}")`;
    const cx = dir > 0 ? 1440 : 480, cy = 470;
    b.style.setProperty("--mx", cx + "px"); b.style.setProperty("--my", cy + "px");
    const lens = document.createElement("div"); lens.className = "lens";
    $("#gallery").insertBefore(lens, $(".gveil"));
    const R = Math.hypot(Math.max(cx, 1920 - cx), Math.max(cy, 1080 - cy)) + 100, T = 1500, t0 = performance.now();
    cap.style.opacity = 0;
    const step = now => {
      const t = Math.min(1, (now - t0) / T), e = t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const r = e * R;
      b.style.setProperty("--r", r + "px");
      const lr = 90 + 160 * Math.sin(Math.PI * t); // the lens swells mid-sweep and shrinks as it leaves
      lens.style.left = (cx - r - lr * .1) + "px"; lens.style.top = (cy - r - lr * .1) + "px";
      lens.style.width = lens.style.height = (2 * r + lr * .2) + "px";
      lens.style.opacity = Math.sin(Math.PI * t);
      if (t < 1) return requestAnimationFrame(step);
      gi = next; showArt(gi);
      b.style.setProperty("--r", "0px"); lens.remove(); cap.style.opacity = 1; lensBusy = false;
    };
    requestAnimationFrame(step);
  }

  let bandT;
  function band() {
    const el = $("#band"); el.classList.remove("run"); void el.offsetWidth; el.classList.add("run");
  }
  function scheduleBand(first) {
    clearTimeout(bandT);
    bandT = setTimeout(() => { if (mode === "gallery") band(); scheduleBand(); }, first ? 2500 : 16000);
  }
  let autoT;
  function autoAdvance() {
    clearInterval(autoT);
    autoT = setInterval(() => { if (mode === "gallery") lensTo(1); }, 20000);
  }

  /* ---------- Modes ---------- */
  function setMode(m) {
    const prev = mode; mode = m;
    stage.classList.toggle("in-gallery", m === "gallery");
    if (m === "gallery") { scheduleBand(true); autoAdvance(); }
    else { clearTimeout(bandT); clearInterval(autoT); }
    if (prev === "np" && m !== "np") VP.np && VP.np.close();
  }
  VP.setMode = setMode;
  VP.stage = stage;

  // The scene grows out of the card's glass: a blurred glass rectangle morphs from the card to the full screen, the
  // scene appears under it, and the glass clears; the words wait until the glass is mostly grown.
  function morph(open, done) {
    const g = $("#glassfade"), c = { x: 1263, y: 45, w: 543, h: 147, r: 34 }, f = { x: 0, y: 0, w: 1920, h: 1080, r: 0 };
    const from = open ? c : f, to = open ? f : c, T = open ? 700 : 520, t0 = performance.now();
    g.style.opacity = 1;
    const step = now => {
      const t = Math.min(1, (now - t0) / T), e = 1 - Math.pow(1 - t, 3);
      const L = k => from[k] + (to[k] - from[k]) * e;
      Object.assign(g.style, { left: L("x") + "px", top: L("y") + "px", width: L("w") + "px", height: L("h") + "px", borderRadius: L("r") + "px" });
      if (open) g.style.opacity = t < .7 ? 1 : 1 - (t - .7) / .3;
      else g.style.opacity = t < .15 ? t / .15 : 1 - Math.max(0, (t - .8) / .2);
      if (open && t > .62) stage.classList.add("np-words");
      if (t < 1) return requestAnimationFrame(step);
      g.style.opacity = 0; done && done();
    };
    requestAnimationFrame(step);
  }

  function openNP() {
    if (!VP.np || !VP.music) return;
    VP.music.start();
    mode = "np";
    stage.classList.remove("np-words");
    VP.np.open();
    stage.classList.add("in-np");
    morph(true);
  }
  function closeNP() {
    stage.classList.remove("np-words", "in-np");
    VP.np.close();
    mode = "home"; zone = "card"; paintFocus();
    morph(false);
  }

  /* ---------- Keys: the remote ---------- */
  let idleT;
  function idle() {
    clearTimeout(idleT);
    idleT = setTimeout(() => { if (mode === "home") setMode("gallery"); }, 60000); // the TV waits five minutes
  }
  function key(k) {
    idle();
    if (k === "Home") { if (mode === "np") closeNP(); setMode("home"); zone = "dock"; idx = 0; paintFocus(); return; }
    if (mode === "np") {
      if (k === "Enter" || k === " ") VP.np.togglePause();
      else if (k === "Escape" || k === "Backspace" || k === "ArrowDown") closeNP();
      return;
    }
    if (mode === "gallery") {
      if (k === "ArrowLeft") lensTo(-1);
      else if (k === "ArrowRight") lensTo(1);
      else if (k === "Escape" || k === "Backspace" || k === "ArrowDown" || k === "Enter") { setMode("home"); zone = "dock"; paintFocus(); }
      return;
    }
    if (zone === "dock") {
      if (k === "ArrowLeft") idx = Math.max(0, idx - 1);
      else if (k === "ArrowRight") idx = Math.min(items.length - 1, idx + 1);
      else if (k === "ArrowUp") zone = "card";
      else if (k === "Enter") {
        const app = items[idx].dataset.app;
        if (app === "Viewport") { setLook(!night); toast(night ? "Night: the warm Ember palette" : "Day"); }
        else toast(`On the TV, this opens ${app}`);
      }
    } else if (zone === "card") {
      if (k === "ArrowDown") zone = "dock";
      else if (k === "ArrowUp") { setMode("gallery"); }
      else if (k === "Enter") return openNP();
      else if (k === "ArrowLeft" || k === "ArrowRight") toast("On the TV, Left and Right skip tracks");
    }
    paintFocus();
  }

  const KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape", "Backspace", "Home"]);
  frame.addEventListener("keydown", e => {
    if (!KEYS.has(e.key)) return;
    e.preventDefault(); key(e.key);
  });
  function wake() { frame.classList.add("live"); frame.focus({ preventScroll: true }); idle(); }
  frame.addEventListener("click", wake);
  $("#demo-start button").addEventListener("click", e => { e.stopPropagation(); wake(); });

  // Clicks on the stage act like the remote: a tile focuses it, the card opens Now playing.
  items.forEach((e, i) => e.addEventListener("click", () => {
    if (mode !== "home") return;
    if (zone === "dock" && idx === i) key("Enter"); else { zone = "dock"; idx = i; paintFocus(); }
  }));
  $("#np-card").addEventListener("click", () => { if (mode === "home") { zone = "card"; paintFocus(); openNP(); } });

  $$(".remote [data-key]").forEach(b => b.addEventListener("click", () => { wake(); key(b.dataset.key); }));
  $$(".remote [data-act]").forEach(b => b.addEventListener("click", () => {
    wake();
    const a = b.dataset.act;
    if (a === "look") setLook(!night);
    else if (a === "gallery") { if (mode === "np") closeNP(); setMode("gallery"); }
    else if (a === "np") { if (mode === "gallery") setMode("home"); if (mode !== "np") { zone = "card"; paintFocus(); openNP(); } }
    else if (a === "mute" && VP.music) { const on = VP.music.toggleMute(); b.textContent = on ? "Sound on" : "Sound off"; }
  }));

  /* ---------- Progress on the card and in the gallery, from the generated song ---------- */
  (function progress() {
    if (VP.music && VP.music.started()) {
      const f = VP.music.fraction();
      $("#card-prog").style.width = f * 100 + "%"; $("#gnp-prog").style.width = f * 100 + "%";
      $("#card-artist").textContent = "Viewport demo loop";
    }
    requestAnimationFrame(progress);
  })();

  /* ---------- Liquid glass refraction (Chromium: SVG filters in backdrop-filter) ---------- */
  // A displacement map per glass shape: neutral grey inside, ramps at the rim, so the picture bends only near the edge,
  // like light through the curved edge of a thick pane.
  function rimMap(w, h, r, bezel) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d"), img = g.createImageData(w, h), d = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      // Signed distance to the rounded rectangle, and its outward direction.
      const qx = Math.abs(x + .5 - w / 2) - (w / 2 - r), qy = Math.abs(y + .5 - h / 2) - (h / 2 - r);
      const ox = Math.max(qx, 0), oy = Math.max(qy, 0), dist = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
      let nx = 0, ny = 0;
      if (qx > 0 && qy > 0) { const l = Math.hypot(ox, oy) || 1; nx = ox / l; ny = oy / l; }
      else if (qx > qy) nx = 1; else ny = 1;
      nx *= Math.sign(x + .5 - w / 2); ny *= Math.sign(y + .5 - h / 2);
      const t = Math.max(0, Math.min(1, 1 + dist / bezel)), k = t * t; // 0 inside, 1 at the rim
      const i = (y * w + x) * 4;
      d[i] = 128 - nx * k * 127; d[i + 1] = 128 - ny * k * 127; d[i + 2] = 128; d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c.toDataURL();
  }
  const svgNS = "http://www.w3.org/2000/svg";
  const defs = document.createElementNS(svgNS, "svg");
  defs.setAttribute("width", 0); defs.setAttribute("height", 0); defs.style.position = "absolute";
  document.body.appendChild(defs);
  function glassFilter(id, w, h, r, bezel, scale) {
    const f = document.createElementNS(svgNS, "filter");
    f.id = id;
    f.setAttribute("x", 0); f.setAttribute("y", 0); f.setAttribute("width", w); f.setAttribute("height", h);
    f.setAttribute("filterUnits", "userSpaceOnUse"); f.setAttribute("color-interpolation-filters", "sRGB");
    f.innerHTML = `<feImage href="${rimMap(w, h, r, bezel)}" x="0" y="0" width="${w}" height="${h}" result="m"/>
      <feDisplacementMap in="SourceGraphic" in2="m" scale="${scale}" xChannelSelector="R" yChannelSelector="G"/>`;
    defs.appendChild(f);
  }
  glassFilter("rf-dock", 1686, 201, 62, 46, 70);
  glassFilter("rf-card", 543, 147, 34, 30, 50);
  const refractOK = /Chrome\//.test(navigator.userAgent) && CSS.supports("backdrop-filter", "url(#a)");
  if (refractOK) {
    stage.classList.add("refract");
    const bf = id => `url(#${id}) blur(22px) saturate(1.5) brightness(1.06)`;
    $("#dock").style.backdropFilter = bf("rf-dock");
    $("#np-card").style.backdropFilter = bf("rf-card");
  }

  /* ---------- Screens strip, lightbox, copy buttons ---------- */
  const strip = $("#strip");
  $$(".strip-nav button").forEach(b => b.addEventListener("click", () => {
    strip.scrollBy({ left: Number(b.dataset.dir) * strip.querySelector("figure").offsetWidth, behavior: "smooth" });
  }));
  const lb = $("#lightbox");
  $$("#strip img").forEach(i => i.addEventListener("click", () => { $("img", lb).src = i.src; lb.classList.add("on"); }));
  lb.addEventListener("click", () => lb.classList.remove("on"));
  document.addEventListener("keydown", e => { if (e.key === "Escape") lb.classList.remove("on"); });

  $$("pre").forEach(pre => {
    const b = document.createElement("button"); b.className = "copy"; b.textContent = "Copy";
    b.addEventListener("click", () => {
      navigator.clipboard.writeText(pre.querySelector("code").innerText).then(() => {
        b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1400);
      });
    });
    pre.appendChild(b);
  });

  // Rotate Home's wallpaper slowly, as the TV does between visits.
  setInterval(() => { if (mode !== "home") setWall((wallIdx + 1) % PAINTINGS.length); }, 30000);
})();
