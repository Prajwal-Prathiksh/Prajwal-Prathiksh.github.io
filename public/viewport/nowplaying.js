/* The demo's Now playing scene: a song generated with Web Audio, and the launcher's own OpenGL ES 3.0 shaders
   (shaders/, from launcher/app/src/main/assets/shaders in the Viewport repository) run in WebGL2, fed from an
   AnalyserNode the way the TV feeds them from Android's Visualizer. Adds VP.music and VP.np for demo.js. Nothing is
   streamed or downloaded besides the shaders. */
"use strict";
window.VP = window.VP || {};

/* ---------- The song: 96 BPM, Am F C G, sixteen bars that loop ---------- */
VP.music = (() => {
  const BPM = 96, S16 = 60 / BPM / 4, BARS = 16, LEN = BARS * 16 * S16;
  const CHORDS = [
    { bass: 55, pad: [220, 261.63, 329.63] },
    { bass: 43.65, pad: [174.61, 220, 261.63] },
    { bass: 65.41, pad: [196, 261.63, 329.63] },
    { bass: 49, pad: [196, 246.94, 293.66] },
  ];
  let ctx, mix, analyser, out, noise, delay, t0 = 0, step = 0, next = 0, timer, muted = false;

  function init() {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    mix = ctx.createGain(); mix.gain.value = .8;
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
    analyser = ctx.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0;
    out = ctx.createGain(); out.gain.value = .55;
    // The analyser sits before the mute, so the mesh still follows the song with the sound off.
    mix.connect(comp); comp.connect(analyser); analyser.connect(out); out.connect(ctx.destination);
    delay = ctx.createDelay(); delay.delayTime.value = S16 * 3;
    const fb = ctx.createGain(); fb.gain.value = .32; const dl = ctx.createGain(); dl.gain.value = .3;
    delay.connect(fb); fb.connect(delay); delay.connect(dl); dl.connect(mix);
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  function env(g, t, a, peak, dec) {
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(.0001, t + a + dec);
  }
  function kick(t) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(42, t + .14);
    env(g, t, .002, 1.1, .42); o.connect(g); g.connect(mix); o.start(t); o.stop(t + .5);
  }
  function hit(t, type, f, q, peak, dec) {
    const s = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    env(g, t, .001, peak, dec); s.connect(fl); fl.connect(g); g.connect(mix); s.start(t); s.stop(t + dec + .05);
  }
  function snare(t) {
    hit(t, "bandpass", 1900, .8, .55, .2);
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = "triangle"; o.frequency.value = 185;
    env(g, t, .001, .35, .09); o.connect(g); g.connect(mix); o.start(t); o.stop(t + .15);
  }
  function bass(t, f, dur) {
    const o = ctx.createOscillator(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = "sawtooth"; o.frequency.value = f; fl.type = "lowpass"; fl.Q.value = 7;
    fl.frequency.setValueAtTime(900, t); fl.frequency.exponentialRampToValueAtTime(160, t + dur);
    env(g, t, .006, .42, dur); o.connect(fl); fl.connect(g); g.connect(mix); o.start(t); o.stop(t + dur + .05);
  }
  function pad(t, notes, dur) {
    const fl = ctx.createBiquadFilter(), g = ctx.createGain(); fl.type = "lowpass"; fl.frequency.value = 1400;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.05, t + .6); g.gain.setValueAtTime(.05, t + dur - .3);
    g.gain.linearRampToValueAtTime(0, t + dur + .5);
    fl.connect(g); g.connect(mix);
    notes.forEach(f => [-7, 7].forEach(c => {
      const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = c;
      o.connect(fl); o.start(t); o.stop(t + dur + .6);
    }));
  }
  function pluck(t, f) {
    const o = ctx.createOscillator(), g = ctx.createGain(), fl = ctx.createBiquadFilter();
    o.type = "square"; o.frequency.value = f; fl.type = "lowpass"; fl.frequency.value = 2600;
    env(g, t, .003, .07, .28); o.connect(fl); fl.connect(g); g.connect(mix); g.connect(delay); o.start(t); o.stop(t + .35);
  }

  // One sixteenth: the arrangement is an intro (pad and hats), a full middle, and a lighter last four bars.
  function play(s, t) {
    const bar = Math.floor(s / 16) % BARS, q = s % 16, ch = CHORDS[bar % 4];
    const full = bar >= 4 && bar < 12, intro = bar < 4;
    if (q === 0) pad(t, ch.pad, 16 * S16);
    if (!intro && (q === 0 || q === 8 || (full && q === 10))) kick(t);
    if (bar >= 12 && q === 0) kick(t);
    if (!intro && (q === 4 || q === 12)) snare(t);
    if (q % 2 === 0) hit(t, "highpass", 7200, .7, q % 4 === 2 ? .2 : .1, q % 4 === 2 ? .12 : .04);
    if (!intro && q % 2 === 0 && q !== 6 && q !== 14) bass(t, q % 8 === 4 ? ch.bass * 2 : ch.bass, S16 * 1.8);
    if (bar >= 2) { const arp = [0, 1, 2, 1, 2, 0, 1, 2]; if (q % 2 === 0 || full) pluck(t, ch.pad[arp[q % 8]] * 2); }
  }
  function pump() {
    while (next < ctx.currentTime + .15) { play(step, next); step++; next += S16; }
  }

  return {
    start() {
      if (!ctx) init();
      if (timer) { ctx.resume(); return; }
      ctx.resume();
      t0 = next = ctx.currentTime + .05; step = 0;
      timer = setInterval(pump, 25); pump();
    },
    started: () => !!timer,
    pause() { ctx && ctx.suspend(); },
    resume() { ctx && ctx.resume(); },
    toggleMute() { muted = !muted; if (out) out.gain.value = muted ? 0 : .55; return !muted; },
    fraction: () => (ctx ? ((ctx.currentTime - t0) % LEN + LEN) % LEN / LEN : 0),
    length: LEN,
    analyser: () => analyser,
  };
})();

/* ---------- The scene ---------- */
VP.np = (() => {
  const PTS = 192, HIST = 48, BANDS = 64, FRINGE_LINES = 10;
  const SHADERS = "shaders/";
  const canvas = document.getElementById("np-gl");
  let gl, progB, progS, quad, vbo, ibo, nIdx, hist, coverTex, raf = 0, open = false, ready = null;
  let head = 0, tOpen = 0, paused = false, pauseV = 0, glintT0 = 0, lastRow = 0, lastFrame = 0;
  const row = new Float32Array(PTS);
  const ceil = new Float32Array(BANDS).fill(1e-4), sm = new Float32Array(BANDS), raw = new Float32Array(BANDS);
  let bassAvg = 0, fft;
  // Colours taken from the generated cover, as the TV takes them from the album art: lavender, Earth blue, sunrise.
  const C1 = [.6, .52, .98], C2 = [.25, .5, .92], C3 = [1, .9, .74];

  // Retried twice: headless Chromium was seen cancelling the first request (net::ERR_ABORTED) while the page loads.
  const src = (n, tries = 3) => fetch(SHADERS + n).then(r => { if (!r.ok) throw new Error(n); return r.text(); })
    .catch(e => { if (tries <= 1) throw e; return new Promise(r => setTimeout(r, 150)).then(() => src(n, tries - 1)); });
  // The launcher's loader #defines PTS and HIST after the version line and inlines grade.glsl; this does the same.
  function prep(s, grade) {
    return s.replace("#version 300 es", `#version 300 es\n#define PTS ${PTS}\n#define HIST ${HIST}`).replace('#include "grade.glsl"', grade);
  }
  function compile(vs, fs) {
    const p = gl.createProgram();
    [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([t, s]) => {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(p, sh);
    });
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }

  async function init() {
    gl = canvas.getContext("webgl2", { antialias: true, alpha: false, premultipliedAlpha: false });
    if (!gl) throw new Error("no webgl2");
    // One at a time: a simple static server can refuse a burst while the page is still loading its media.
    const got = [];
    for (const n of ["quad.vert", "backdrop.frag", "strings.vert", "strings.frag", "grade.glsl"]) got.push(await src(n));
    const [qv, bf, sv, sf, gr] = got;
    progB = compile(prep(qv, gr), prep(bf, gr));
    progS = compile(prep(sv, gr), prep(sf, gr));

    quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

    // Two vertices per point (side −1 and +1); a quad per segment. Lines are in order of age, newest first, so the
    // fringe passes draw just the first FRINGE_LINES lines' indices.
    const v = new Float32Array(HIST * PTS * 6), idx = new Uint16Array(HIST * (PTS - 1) * 6);
    let k = 0, j = 0;
    for (let i = 0; i < HIST; i++) for (let x = 0; x < PTS; x++) { v.set([x, i, -1, x, i, 1], k); k += 6; }
    for (let i = 0; i < HIST; i++) for (let x = 0; x < PTS - 1; x++) {
      const a = (i * PTS + x) * 2; idx.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], j); j += 6;
    }
    nIdx = idx.length;
    vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);

    hist = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, hist);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, PTS, HIST, 0, gl.RED, gl.FLOAT, new Float32Array(PTS * HIST));
    [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach(p => gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST));

    coverTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, coverTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, document.querySelector(".np-cover"));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
  }

  // The launcher's band mapping: log-spaced bins, a per-band ceiling that adapts to the song, squared, a fast attack
  // and slow decay, soft three-tap smoothing, and a boost on the kick.
  function bands() {
    const an = VP.music.analyser();
    if (!an) return;
    if (!fft) fft = new Float32Array(an.frequencyBinCount);
    an.getFloatFrequencyData(fft);
    for (let i = 0; i < BANDS; i++) {
      const lo = Math.floor(Math.pow(380, i / BANDS)), hi = Math.max(lo + 1, Math.floor(Math.pow(380, (i + 1) / BANDS)));
      let m = 0; for (let b = lo; b < hi; b++) m = Math.max(m, Math.pow(10, fft[b] / 20));
      ceil[i] = Math.max(m, ceil[i] * .996, 4e-4);
      let n = m / ceil[i]; n *= n;
      sm[i] += (n - sm[i]) * (n > sm[i] ? .38 : .16);
    }
    for (let i = 0; i < BANDS; i++) raw[i] = .25 * sm[Math.max(0, i - 1)] + .5 * sm[i] + .25 * sm[Math.min(BANDS - 1, i + 1)];
    const bass = (raw[0] + raw[1] + raw[2] + raw[3] + raw[4]) / 5;
    const boost = 1 + Math.min(.7, Math.max(0, bass - bassAvg) * 2.4);
    bassAvg += (bass - bassAvg) * .08;
    // Mirror: bass in the middle, treble at both edges, Catmull-Rom between bands.
    for (let x = 0; x < PTS; x++) {
      const m = Math.abs(2 * x / (PTS - 1) - 1), b = m * (BANDS - 1), i = Math.floor(b), t = b - i;
      const p = k => raw[Math.min(BANDS - 1, Math.max(0, i + k))];
      const p0 = p(-1), p1 = p(0), p2 = p(1), p3 = p(2);
      const h = .5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
      row[x] = Math.max(0, h) * (1 + (boost - 1) * (1 - m));
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.min(1920, Math.round(canvas.clientWidth * dpr)), h = Math.round(w * 9 / 16);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    const t = (now - tOpen) / 1000;

    // A new line every 1/60 s while playing, whatever the display's refresh rate, so the sheet moves as on the TV.
    if (!paused && now - lastRow >= 16) {
      lastRow = now; bands();
      head = (head + 1) % HIST;
      gl.bindTexture(gl.TEXTURE_2D, hist);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, head, PTS, 1, gl.RED, gl.FLOAT, row);
    }
    // The grey grade eases in over about half a second, whatever the frame rate.
    const dt = Math.min(.1, (now - (lastFrame || now)) / 1000); lastFrame = now;
    pauseV += ((paused ? 1 : 0) - pauseV) * (1 - Math.exp(-dt * 6));
    const sat = 1 - .88 * pauseV, dim = 1 - .38 * pauseV;
    const rise = Math.min(1, Math.max(0, (t - .25) / 1.2)), riseE = 1 - Math.pow(1 - rise, 3);
    const back = Math.min(1, t / .5);

    gl.disable(gl.BLEND);
    gl.useProgram(progB.p);
    const ub = progB.u;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, coverTex);
    gl.uniform1i(ub.uA, 0); gl.uniform1i(ub.uB, 0);
    gl.uniform1f(ub.uMix, 0); gl.uniform1f(ub.uRotA, now / 1000 * .02); gl.uniform1f(ub.uRotB, 0);
    gl.uniform1f(ub.uBack, back); gl.uniform3fv(ub.uC1, C1);
    gl.uniform1f(ub.uSat, sat); gl.uniform1f(ub.uDim, dim);
    gl.uniform4f(ub.uRect, 0, 0, 1920, 1080);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(progS.p);
    const u = progS.u;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, hist); gl.uniform1i(u.uHist, 1);
    gl.uniform1i(u.uHead, head); gl.uniform1f(u.uNow, now / 1000);
    gl.uniform3fv(u.uC1, C1); gl.uniform3fv(u.uC2, C2); gl.uniform3fv(u.uC3, C3);
    gl.uniform1f(u.uRise, riseE); gl.uniform1f(u.uPause, pauseV);
    // The glint crosses the frozen sheet every six seconds.
    const gp = ((now - glintT0) / 1000) % 6;
    gl.uniform1f(u.uGlint, -500 + gp / 2.6 * 2900);
    gl.uniform1f(u.uSat, sat); gl.uniform1f(u.uDim, dim);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.uniform2f(u.uOff, 0, 0); gl.uniform4f(u.uTint, 0, 0, 0, -1);
    gl.drawElements(gl.TRIANGLES, nIdx, gl.UNSIGNED_SHORT, 0);
    const nf = FRINGE_LINES * (PTS - 1) * 6;
    gl.uniform2f(u.uOff, 2.2, .6); gl.uniform4f(u.uTint, 1, .19, .31, .27);
    gl.drawElements(gl.TRIANGLES, nf, gl.UNSIGNED_SHORT, 0);
    gl.uniform2f(u.uOff, -2.2, -.6); gl.uniform4f(u.uTint, .19, .44, 1, .27);
    gl.drawElements(gl.TRIANGLES, nf, gl.UNSIGNED_SHORT, 0);

    // Progress line and times.
    const f = VP.music.fraction(), L = VP.music.length, s = Math.floor(f * L);
    document.getElementById("np-bar").style.width = f * 100 + "%";
    document.getElementById("np-t0").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    document.getElementById("np-t1").textContent = `${Math.floor(L / 60)}:${String(Math.round(L % 60)).padStart(2, "0")}`;
  }

  return {
    open() {
      open = true; tOpen = performance.now();
      if (paused) { paused = false; VP.music.resume(); document.getElementById("np-state").textContent = "Playing"; }
      // A failed start (no WebGL2, or a shader that didn't load) is retried on the next open.
      document.getElementById("np").classList.remove("nogl");
      ready = ready || init().catch(e => {
        console.warn("Now playing:", e); ready = null; gl = null;
        document.getElementById("np").classList.add("nogl"); throw e;
      });
      ready.then(() => { if (open && !raf) raf = requestAnimationFrame(frame); }, () => {});
    },
    close() { open = false; cancelAnimationFrame(raf); raf = 0; },
    togglePause() {
      paused = !paused; glintT0 = performance.now();
      paused ? VP.music.pause() : VP.music.resume();
      document.getElementById("np-state").textContent = paused ? "Paused" : "Playing";
    },
  };
})();
