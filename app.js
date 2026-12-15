const MAX_SECONDS = 15;
const LONG_SIDE = 1280;          // longest side of the exported video
const SUB_X = 3, SUB_Y = 5;      // samples per character, used to match shapes
const SHAPES = " .'`,-_~:;=+*^\"|!/\\()[]{}<>?7ivxczsoaeunrtfjlILTYVXZUCJOQ0GDAHKNMWB8&%#$@";
const TRADEMARK = 'Developed by Abdullah';
const KATAKANA = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾜﾝ0123456789';
// colour themes: from dark areas to bright areas
const THEMES = {
  crimson: ['#3a0410', '#8b0f24', '#d61f45', '#ff6b6b', '#fff0ee'],
  noir:    ['#2a2a2e', '#77777e', '#c4c4ca', '#ffffff'],
  ember:   ['#3b0a02', '#a82a05', '#ff6a00', '#ffc24a', '#fff6d5'],
  ocean:   ['#06203a', '#0b5c8f', '#19b5c9', '#c8fbff'],
  gold:    ['#2b1d03', '#8a6410', '#e0ac2b', '#fff0b8'],
  green:   ['#06260f', '#127a35', '#3ddc6a', '#d5ffe0']
};
const luts = {};
for (const [name, stops] of Object.entries(THEMES)) {
  const rgb = stops.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
  luts[name] = Array.from({ length: 256 }, (_, i) => {
    const t = i / 255 * (rgb.length - 1), k = Math.min(rgb.length - 2, Math.floor(t));
    return rgb[k].map((v, c) => v + (rgb[k + 1][c] - v) * (t - k));
  });
}
const SEGMENTER = 'https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1.1675465747/';

const $ = id => document.getElementById(id);
const out = $('out');
const ctx = out.getContext('2d', { willReadFrequently: false });
const small = document.createElement('canvas');           // the video, shrunk
const smallCtx = small.getContext('2d', { willReadFrequently: true });
const glowCanvas = document.createElement('canvas');
const glowCtx = glowCanvas.getContext('2d');
const maskCanvas = document.createElement('canvas');      // where the person is
const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });

const video = document.createElement('video');
video.playsInline = true;
video.muted = true;
video.loop = true;
video.preload = 'auto';
video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
document.body.appendChild(video);                          // iOS needs it in the page

let grid = null;      // size of the character grid and the glyph pictures
let audio = null;     // created on first use (browsers require a click first)
let busy = false;
let objectUrl = null;

const settings = () => ({
  contrast: +$('contrast').value,
  black: +$('black').value,
  ramp: $('ramp').value,
  mode: $('mode').value,
  edges: $('edges').checked,
  glow: $('glow').checked,
  cutout: $('cutout').checked,
  word: $('word').value.replace(/\s+/g, '') || 'ABDULLAH',
  particles: $('particles').value,
  cinema: $('cinema').checked
});

const status = message => { $('status').textContent = message; };
const clamp = v => v < 0 ? 0 : v > 1 ? 1 : v;

// ---------- Grid and glyphs ----------

// Draw every character once and remember which pixels it covers.
function makeGlyph(ch, cw, chh) {
  const c = document.createElement('canvas');
  c.width = cw; c.height = chh;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.font = `bold ${Math.min(chh, cw / 0.6)}px monospace`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  g.fillText(ch, cw / 2, chh / 2);
  const data = g.getImageData(0, 0, cw, chh).data;
  const alpha = new Uint8Array(cw * chh);
  const shape = new Float32Array(SUB_X * SUB_Y);
  const counts = new Float32Array(SUB_X * SUB_Y);
  for (let y = 0; y < chh; y++) {
    for (let x = 0; x < cw; x++) {
      const a = data[(y * cw + x) * 4 + 3];
      alpha[y * cw + x] = a;
      const k = Math.floor(y * SUB_Y / chh) * SUB_X + Math.floor(x * SUB_X / cw);
      shape[k] += a / 255; counts[k]++;
    }
  }
  let mean = 0;
  for (let k = 0; k < shape.length; k++) { shape[k] /= counts[k] || 1; mean += shape[k]; }
  return { ch, alpha, shape, mean: mean / shape.length };
}

function makeBraille(bits, cw, chh) {
  const c = document.createElement('canvas');
  c.width = cw; c.height = chh;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  for (let i = 0; i < 8; i++) {
    if (!(bits & (1 << i))) continue;
    g.beginPath();
    g.arc(cw * (0.28 + 0.44 * (i & 1)), chh * (0.14 + 0.24 * (i >> 1)), Math.max(0.8, cw * 0.19), 0, 7);
    g.fill();
  }
  const data = g.getImageData(0, 0, cw, chh).data;
  return { alpha: Uint8Array.from({ length: cw * chh }, (_, i) => data[i * 4 + 3]) };
}

function setupGrid() {
  if (!video.videoWidth) return;
  const scale = LONG_SIDE / Math.max(video.videoWidth, video.videoHeight);
  const width = 2 * Math.round(video.videoWidth * scale / 2);
  const height = 2 * Math.round(video.videoHeight * scale / 2);
  const cw = Math.max(5, Math.round(width / +$('cols').value));
  const ch = Math.round(cw * 1.75);
  const cols = Math.floor(width / cw), rows = Math.floor(height / ch);
  out.width = width; out.height = height;
  small.width = cols * SUB_X; small.height = rows * SUB_Y;
  maskCanvas.width = small.width; maskCanvas.height = small.height;
  glowCanvas.width = Math.round(width / 5); glowCanvas.height = Math.round(height / 5);

  const cache = new Map();
  const glyph = c => cache.get(c) || cache.set(c, makeGlyph(c, cw, ch)).get(c);
  const shapes = [...SHAPES].map(glyph);
  const densest = Math.max(...shapes.map(g => g.mean));
  const dots = [];
  const braille = bits => dots[bits] || (dots[bits] = makeBraille(bits, cw, ch));
  grid = {
    braille, cw, ch, cols, rows, width, height, glyph, shapes, densest,
    image: ctx.createImageData(width, height),
    last: new Int16Array(cols * rows).fill(-1)
  };
}

// Pick the character whose shape is closest to this patch of the picture.
function matchShape(patch, mean, previous) {
  const { shapes, densest } = grid;
  let best = 0, bestCost = Infinity, previousCost = Infinity;
  for (let i = 0; i < shapes.length; i++) {
    const g = shapes[i];
    const coverage = g.mean / densest;
    let cost = 6 * (coverage - mean) * (coverage - mean);
    for (let k = 0; k < patch.length && cost < previousCost + 1; k++) {
      const d = (patch[k] - mean) - (g.shape[k] - g.mean);
      cost += d * d;
    }
    if (i === previous) previousCost = cost;
    if (cost < bestCost) { bestCost = cost; best = i; }
  }
  // keep last frame's character unless the new one is clearly better (less flicker)
  return previousCost < bestCost * 1.15 + 0.02 ? previous : best;
}

// ---------- Rendering ----------

// Copy one character into the picture in the given colour.
function stamp(glyph, left, top, r, g, b, paper) {
  const { cw, ch, width, height, image } = grid;
  const px = image.data;
  for (let y = 0; y < ch; y++) {
    if (top + y < 0 || top + y >= height) continue;
    for (let x = 0; x < cw; x++) {
      const a = glyph.alpha[y * cw + x];
      if (!a || left + x < 0 || left + x >= width) continue;
      const i = ((top + y) * width + left + x) * 4, t = a / 255;
      px[i] += (r - px[i]) * t;
      px[i + 1] += (g - px[i + 1]) * t;
      px[i + 2] += (b - px[i + 2]) * t;
    }
  }
}

function colourFor(mode, value, r, g, b, across) {
  if (mode === 'color') {
    const grey = 0.299 * r + 0.587 * g + 0.114 * b;
    const lift = Math.pow(Math.max(grey, 8) / 255, -0.3);  // brighten: thin letters look dim
    const boost = v => Math.min(255, Math.max(0, (grey + (v - grey) * 1.35) * lift));
    return [boost(r), boost(g), boost(b)];
  }
  if (mode === 'paper') return [27, 22, 24];
  if (mode === 'neon') {                                   // pink to violet to cyan, left to right
    const s = 0.4 + 0.6 * value;
    return [(255 - 225 * across) * s, (40 + 200 * across) * s, (170 + 85 * across) * s];
  }
  // 'demo' look: silver everywhere, but red parts of the picture stay crimson
  if (mode === 'silver') {
    if (r > 70 && r > g * 1.45 && r > b * 1.35) return luts.crimson[Math.min(255, 90 + value * 120) | 0];
    return luts.noir[value * 255 | 0];
  }
  return luts[mode][Math.min(255, (0.18 + 0.82 * value) * 255) | 0];
}

function render() {
  if (!grid || video.readyState < 2) return;
  const { cols, rows, cw, ch, width, height, image, last } = grid;
  const { contrast, black, ramp, mode, edges, glow, cutout, word, particles, cinema } = settings();
  const time = video.currentTime, tick = Math.floor(time * 8);
  const letters = [...word.toUpperCase()];
  const paper = mode === 'paper';

  smallCtx.drawImage(video, 0, 0, small.width, small.height);
  const px = smallCtx.getImageData(0, 0, small.width, small.height).data;
  const mask = cutout && maskReady ? maskCtx.getImageData(0, 0, small.width, small.height).data : null;

  const light = new Float32Array(cols * rows);             // brightness per character
  const colour = new Float32Array(cols * rows * 3);
  const patches = new Float32Array(cols * rows * SUB_X * SUB_Y);
  const n = SUB_X * SUB_Y;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      for (let k = 0; k < n; k++) {
        const p = ((y * SUB_Y + (k / SUB_X | 0)) * small.width + x * SUB_X + k % SUB_X) * 4;
        let l = (0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2]) / 255;
        l = clamp((l - 0.5) * contrast + 0.5);
        if (paper) l = 1 - l;
        l = l <= black ? 0 : (l - black) / (1 - black);
        if (mask) l *= clamp((mask[p + 3] / 255 - 0.3) * 2.5);
        patches[i * n + k] = l;
        light[i] += l / n;
        colour[i * 3] += px[p] / n;
        colour[i * 3 + 1] += px[p + 1] / n;
        colour[i * 3 + 2] += px[p + 2] / n;
      }
    }
  }

  const bg = paper ? [244, 240, 230] : [0, 0, 0];
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = bg[0]; d[i + 1] = bg[1]; d[i + 2] = bg[2]; d[i + 3] = 255; }

  const chars = [...ramp];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x, value = light[i];
      let glyph = null;
      if (edges) { const e = edgeChar(light, x, y, cols, rows); if (e) glyph = grid.glyph(e); }
      let shown = value;                                      // brightness used for colour
      if (!glyph) {
        if (value < 0.04) { last[i] = -1; continue; }
        if (ramp === 'shape') {
          last[i] = matchShape(patches.subarray(i * n, i * n + n), value, last[i]);
          glyph = grid.shapes[last[i]];
        } else if (ramp === 'braille') {
          let bits = 0;
          for (let d = 0; d < 8; d++) {
            const sx = d & 1 ? 2 : 0, sy = [0, 1, 3, 4][d >> 1];
            // ordered dithering keeps soft shading
            if (patches[i * n + sy * SUB_X + sx] > 0.12 + [0, 4, 6, 2, 1, 5, 7, 3][d] * 0.085) bits |= 1 << d;
          }
          if (!bits) continue;
          glyph = grid.braille(bits);
        } else if (ramp === 'matrix') {
          const speed = 6 + (x * 37 % 11);
          const trail = ((y - time * speed + x * 53) % 28 + 28) % 28 / 28;   // falling streaks
          shown = Math.min(1, value * (0.45 + trail));
          glyph = grid.glyph(KATAKANA[(x * 31 + y * 17 + ((tick + x * y) % 23 === 0 ? tick : 0)) % KATAKANA.length]);
        } else if (ramp === 'word') {
          glyph = grid.glyph(letters[(x + y * 3) % letters.length]);
        } else {
          glyph = grid.glyph(chars[Math.round(value * (chars.length - 1))]);
        }
      }
      const [r, g, b] = colourFor(mode, shown, colour[i * 3], colour[i * 3 + 1], colour[i * 3 + 2], x / cols);
      stamp(glyph, x * cw, y * ch, r, g, b, paper);
    }
  }
  if (particles !== 'none') drawParticles(particles, mode, time);
  ctx.putImageData(image, 0, 0);

  if (glow && !paper) {
    glowCtx.clearRect(0, 0, glowCanvas.width, glowCanvas.height);
    glowCtx.drawImage(out, 0, 0, glowCanvas.width, glowCanvas.height);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.75;
    ctx.drawImage(glowCanvas, 0, 0, width, height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  if (cinema) drawCinema(paper);
  drawTrademark(paper);
}

function drawCinema(paper) {
  const { width, height } = grid;
  const shade = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * 0.35,
    width / 2, height / 2, Math.hypot(width, height) * 0.55);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, paper ? 'rgba(60,30,20,0.25)' : 'rgba(0,0,0,0.75)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';                      // scan lines
  for (let y = 0; y < height; y += 4) ctx.fillRect(0, y, width, 1);
}

// The signature on every frame, so it is part of exported videos and GIFs.
function drawTrademark(paper) {
  const { width, height } = grid;
  const size = Math.max(16, Math.round(Math.min(width, height) * 0.03));
  ctx.font = `bold ${size}px monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  const w = ctx.measureText(TRADEMARK).width, pad = size * 0.6;
  ctx.fillStyle = paper ? 'rgba(244,240,230,0.85)' : 'rgba(0,0,0,0.65)';
  ctx.fillRect(width - w - pad * 2, height - size - pad * 2, w + pad * 1.5, size + pad);
  ctx.fillStyle = paper ? '#8b0f24' : '#ff4d68';
  ctx.fillText(TRADEMARK, width - pad * 1.25, height - pad * 1.4);
  ctx.textAlign = 'left';
}

// Embers, rain, snow or petals. Their positions depend only on the time.
function drawParticles(kind, mode, time) {
  const { width, height } = grid;
  const style = {
    embers: { chars: ".*+'", tint: [255, 90, 60], count: 150, fall: -0.07, drift: 25 },
    rain:   { chars: "|/:'", tint: [150, 180, 215], count: 320, fall: 0.8, drift: -90 },
    snow:   { chars: ".*o+", tint: [235, 238, 245], count: 200, fall: 0.09, drift: 20 },
    petals: { chars: "@0o~", tint: [214, 31, 69], count: 90, fall: 0.12, drift: 90 }
  }[kind];
  const glyphs = [...style.chars].map(grid.glyph);
  const random = i => { const v = Math.sin(i * 127.1) * 43758.5453; return v - Math.floor(v); };
  const wrap = (v, size) => ((v % size) + size) % size;
  for (let i = 0; i < style.count; i++) {
    const down = wrap(random(i + 1) + time * style.fall * (0.6 + random(i + 2)), 1);
    const x = wrap(random(i + 3) * width + Math.sin(time * 1.5 + i) * 18 + time * style.drift * (0.4 + random(i + 4)), width);
    const fade = Math.sin(down * Math.PI) * (0.35 + 0.65 * random(i + 5));
    const tint = mode === 'paper' ? [70, 50, 55] : style.tint.map(v => v * fade);
    stamp(glyphs[i % glyphs.length], Math.round(x), Math.round(down * height), ...tint);
  }
}

// Sobel filter: where brightness changes sharply, draw a line that follows the edge.
function edgeChar(l, x, y, cols, rows) {
  if (x < 1 || y < 1 || x >= cols - 1 || y >= rows - 1) return null;
  const i = y * cols + x;
  const gx = l[i - cols + 1] + 2 * l[i + 1] + l[i + cols + 1] - l[i - cols - 1] - 2 * l[i - 1] - l[i + cols - 1];
  const gy = l[i + cols - 1] + 2 * l[i + cols] + l[i + cols + 1] - l[i - cols - 1] - 2 * l[i - cols] - l[i - cols + 1];
  if (Math.hypot(gx, gy) < 1.1) return null;
  const angle = (Math.atan2(gy, gx) * 180 / Math.PI + 180) % 180;
  if (angle < 22.5 || angle >= 157.5) return '|';
  if (angle < 67.5) return '/';
  if (angle < 112.5) return '-';
  return '\\';
}

// ---------- Background removal (finds people, runs on the device) ----------

let segmenter = null;
let maskReady = false;

async function loadSegmenter() {
  if (segmenter) return;
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SEGMENTER + 'selfie_segmentation.js';
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = () => { script.remove(); reject(new Error('Background removal needs an internet connection the first time.')); };
    document.head.appendChild(script);
  });
  const model = new window.SelfieSegmentation({ locateFile: file => SEGMENTER + file });
  model.setOptions({ modelSelection: 0 });
  model.onResults(results => {
    maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    maskCtx.drawImage(results.segmentationMask, 0, 0, maskCanvas.width, maskCanvas.height);
    maskReady = true;
  });
  await model.initialize();
  segmenter = model;
}

// Draw the current video frame, finding the person first if asked to.
let working = null;
function drawFrame() {
  if (!$('cutout').checked || !segmenter) { render(); return Promise.resolve(); }
  if (!working) {
    working = segmenter.send({ image: video })
      .then(render)
      .catch(() => { $('cutout').checked = false; status('Background removal failed in this browser.'); })
      .finally(() => { working = null; });
  }
  return working;
}
// Same, but never reuses a frame that started before now (for exports).
async function drawExactFrame() { await working; await drawFrame(); }

function loop() {
  if (!busy && !video.paused) drawFrame();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------- Loading ----------

const once = (target, event) => new Promise((resolve, reject) => {
  const done = () => { cleanup(); resolve(); };
  const fail = () => { cleanup(); reject(new Error('This browser cannot read that video. Try an MP4 (H.264) file.')); };
  const cleanup = () => { target.removeEventListener(event, done); target.removeEventListener('error', fail); };
  target.addEventListener(event, done);
  target.addEventListener('error', fail);
});

async function seek(time) {
  if (Math.abs(video.currentTime - time) < 0.001 && !video.seeking) return;
  const seeked = once(video, 'seeked');
  video.currentTime = time;
  await seeked;
}

async function load(blob) {
  if (busy) return;
  $('studio').hidden = true;
  grid = null;
  status('Loading...');
  try {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(blob);
    const ready = once(video, 'loadeddata');
    video.src = objectUrl;
    video.load();
    maskReady = false;
    await ready;
    // Some recorded WebM files report no length until you seek to the end.
    if (video.duration === Infinity) { await seek(1e6); await seek(0); }
    if (video.duration > MAX_SECONDS + 0.5) {
      throw new Error(`That clip is ${Math.round(video.duration)} seconds. Please use ${MAX_SECONDS} seconds or less.`);
    }
    setupGrid();
    $('studio').hidden = false;
    status('');
    await play();
  } catch (error) {
    status(error.message);
  }
}

async function play() {
  try { await video.play(); $('play').textContent = 'Pause'; }
  catch { $('play').textContent = 'Play'; drawFrame(); }
}

// ---------- Sound ----------

function setupAudio() {
  if (audio) return audio;
  const context = new AudioContext();
  const source = context.createMediaElementSource(video);
  const speakers = context.createGain();
  const recorder = context.createMediaStreamDestination();
  speakers.gain.value = 0;
  source.connect(speakers).connect(context.destination);
  source.connect(recorder);
  video.muted = false;                                     // volume is now controlled by the gain
  audio = { context, speakers, stream: recorder.stream };
  return audio;
}

// ---------- Export ----------

function save(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll('button, input, select').forEach(el => { el.disabled = value; });
}

async function exportVideo() {
  if (!window.MediaRecorder || !out.captureStream) {
    status('This browser cannot record video. Try the GIF button.');
    return;
  }
  const type = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']
    .find(t => MediaRecorder.isTypeSupported(t));
  if (!type) { status('This browser cannot record video. Try the GIF button.'); return; }

  setBusy(true);
  let frame = 0, hidden = false;
  const onHide = () => { if (document.hidden) { hidden = true; video.pause(); video.dispatchEvent(new Event('ended')); } };
  try {
    const sound = setupAudio();
    await sound.context.resume();
    sound.speakers.gain.value = 0;
    video.pause();
    video.loop = false;
    await seek(0);
    await drawExactFrame();

    const picture = out.captureStream(30);
    const stream = new MediaStream([...picture.getVideoTracks(), ...sound.stream.getAudioTracks()]);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12_000_000 });
    const chunks = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    const ended = once(video, 'ended');
    document.addEventListener('visibilitychange', onHide);

    const draw = () => {
      drawFrame();
      status(`Recording ${Math.min(99, Math.round(video.currentTime / video.duration * 100))}%`);
      frame = requestAnimationFrame(draw);
    };
    recorder.start();
    await video.play();
    draw();
    await ended;
    cancelAnimationFrame(frame);
    await drawExactFrame();
    recorder.stop();
    await stopped;
    picture.getTracks().forEach(t => t.stop());

    if (hidden) throw new Error('Recording stopped because the tab was hidden. Please try again.');
    save(new Blob(chunks, { type }), `ascii-clip.${type.startsWith('video/mp4') ? 'mp4' : 'webm'}`);
    status('Video saved.');
  } catch (error) {
    status(error.message);
  } finally {
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', onHide);
    video.loop = true;
    setBusy(false);
    updateSound();
    play();
  }
}

// Choose 256 colours from the frames (median cut), and a fast way to look them up.
function gifPalette(counts) {
  const all = [...counts].map(([key, n]) => ({ c: [(key >> 10) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4], n }));
  const boxes = [all];
  while (boxes.length < 256) {
    let pick = -1, channel = 0, widest = 0;
    boxes.forEach((box, b) => {
      if (box.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let lo = 255, hi = 0;
        for (const e of box) { lo = Math.min(lo, e.c[c]); hi = Math.max(hi, e.c[c]); }
        const score = (hi - lo) * Math.sqrt(box.reduce((s, e) => s + e.n, 0));
        if (score > widest) { widest = score; pick = b; channel = c; }
      }
    });
    if (pick < 0) break;
    const box = boxes[pick].sort((p, q) => p.c[channel] - q.c[channel]);
    const half = box.reduce((s, e) => s + e.n, 0) / 2;
    let cut = 0, sum = 0;
    while (cut < box.length - 1 && sum < half) sum += box[cut++].n;
    boxes[pick] = box.slice(0, cut);
    boxes.push(box.slice(cut));
  }
  const colors = boxes.map(box => {
    const total = box.reduce((s, e) => s + e.n, 0);
    return [0, 1, 2].map(c => Math.round(box.reduce((s, e) => s + e.c[c] * e.n, 0) / total));
  });
  const cache = new Int16Array(32768).fill(-1);
  const index = (r, g, b) => {
    const key = (r >> 3) << 10 | (g >> 3) << 5 | (b >> 3);
    if (cache[key] < 0) {
      let best = 0, distance = Infinity;
      colors.forEach((c, i) => {
        const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
        if (d < distance) { distance = d; best = i; }
      });
      cache[key] = best;
    }
    return cache[key];
  };
  return { colors, index };
}

async function exportGif() {
  setBusy(true);
  try {
    const fps = 10;
    video.pause();
    const scale = Math.min(1, 600 / out.width);
    const frameCanvas = document.createElement('canvas');
    frameCanvas.width = Math.round(out.width * scale);
    frameCanvas.height = Math.round(out.height * scale);
    const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });
    const total = Math.max(1, Math.floor(video.duration * fps));
    const grab = async n => {
      await seek(n / fps);
      await drawExactFrame();
      frameCtx.drawImage(out, 0, 0, frameCanvas.width, frameCanvas.height);
      return frameCtx.getImageData(0, 0, frameCanvas.width, frameCanvas.height).data;
    };
    status('Choosing colours...');
    const counts = new Map();
    for (let s = 0; s < 6; s++) {
      const data = await grab(Math.floor(s * total / 6));
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | (data[i + 2] >> 3);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    const palette = gifPalette(counts);
    const gif = createGif(frameCanvas.width, frameCanvas.height, palette.colors);

    for (let n = 0; n < total; n++) {
      const data = await grab(n);
      const indexes = new Uint8Array(data.length / 4);
      for (let i = 0; i < indexes.length; i++) indexes[i] = palette.index(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      gif.addFrame(indexes, 1000 / fps);
      status(`Making GIF ${Math.round((n + 1) / total * 100)}%`);
      await new Promise(r => setTimeout(r));                // let the page update
    }
    save(gif.finish(), 'ascii-clip.gif');
    status('GIF saved.');
  } catch (error) {
    status(error.message);
  } finally {
    setBusy(false);
    play();
  }
}

// ---------- Controls ----------

function updateSound() {
  const on = $('sound').checked;
  if (on) setupAudio().context.resume();
  if (audio) audio.speakers.gain.value = on ? 1 : 0;
}

$('file').addEventListener('change', e => { if (e.target.files[0]) load(e.target.files[0]); e.target.value = ''; });
async function makeSample() {
  const c = document.createElement('canvas');
  c.width = 480; c.height = 600;
  const g = c.getContext('2d');
  const paint = t => {
    const a = t * Math.PI / 2;                             // one loop every 4 seconds
    g.fillStyle = '#000'; g.fillRect(0, 0, 480, 600);
    const ball = (x, y, r, light, dark) => {
      const fill = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
      fill.addColorStop(0, light); fill.addColorStop(1, dark);
      g.fillStyle = fill; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    };
    ball(240, 290, 125, '#ffffff', '#3a3a44');
    for (let i = 0; i < 40; i++) {
      const p = a + i / 40 * Math.PI * 2;
      ball(240 + Math.cos(p) * 200, 290 + Math.sin(p) * 62 - Math.cos(p) * 45, 9 + 7 * (Math.sin(p) + 1), '#ff8a8a', '#7a0718');
    }
    g.fillStyle = '#ffc2cc'; g.font = 'bold 56px monospace'; g.textAlign = 'center';
    g.fillText('ASCII CLIP', 240, 545);
  };
  paint(0);
  const stream = c.captureStream(30);
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = e => chunks.push(e.data);
  const stopped = new Promise(resolve => { recorder.onstop = resolve; });
  recorder.start();
  const start = performance.now();
  await new Promise(resolve => {
    const step = () => {
      const t = (performance.now() - start) / 1000;
      paint(t);
      if (t < 4) requestAnimationFrame(step); else resolve();
    };
    step();
  });
  recorder.stop();
  await stopped;
  stream.getTracks().forEach(t => t.stop());
  return new Blob(chunks, { type: recorder.mimeType });
}

$('sample').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  status('Making a sample clip (4 seconds)...');
  try {
    const blob = await makeSample();
    setBusy(false);
    await load(blob);
  } catch {
    status('This browser cannot make the sample. Choose your own video instead.');
  } finally {
    setBusy(false);
  }
});

// one-click looks
const LOOKS = {
  crimson: { ramp: 'shape',   mode: 'crimson', particles: 'embers', glow: true,  cinema: true,  edges: false },
  silver:  { ramp: 'shape',   mode: 'silver',  particles: 'petals', glow: true,  cinema: true,  edges: false },
  matrix:  { ramp: 'matrix',  mode: 'green',   particles: 'none',   glow: true,  cinema: true,  edges: false },
  neon:    { ramp: 'braille', mode: 'neon',    particles: 'none',   glow: true,  cinema: false, edges: false },
  name:    { ramp: 'word',    mode: 'color',   particles: 'none',   glow: true,  cinema: false, edges: false },
  ink:     { ramp: 'shape',   mode: 'paper',   particles: 'none',   glow: false, cinema: false, edges: true }
};
function applyLook(name) {
  for (const [id, value] of Object.entries(LOOKS[name])) {
    if (typeof value === 'boolean') $(id).checked = value; else $(id).value = value;
  }
  document.querySelectorAll('[data-look]').forEach(b => b.setAttribute('aria-pressed', b.dataset.look === name));
  if (grid) grid.last.fill(-1);
  if (!busy) drawFrame();
}
document.querySelectorAll('[data-look]').forEach(b => b.addEventListener('click', () => applyLook(b.dataset.look)));

const drop = $('drop');
['dragenter', 'dragover'].forEach(n => window.addEventListener(n, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(n => window.addEventListener(n, e => { e.preventDefault(); drop.classList.remove('over'); }));
window.addEventListener('drop', e => { if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]); });

const redraw = () => { if (!busy) drawFrame(); };
$('cols').addEventListener('input', () => { setupGrid(); redraw(); });
['contrast', 'black', 'ramp', 'mode', 'edges', 'glow', 'particles', 'cinema', 'word'].forEach(id => $(id).addEventListener('input', redraw));
$('cutout').addEventListener('change', async () => {
  if ($('cutout').checked) {
    status('Loading background removal...');
    try { await loadSegmenter(); status(''); }
    catch (error) { $('cutout').checked = false; status(error.message || 'Background removal is not available.'); }
  }
  redraw();
});
$('sound').addEventListener('change', updateSound);
$('play').addEventListener('click', () => {
  if (video.paused) play();
  else { video.pause(); $('play').textContent = 'Play'; }
});
$('video-btn').addEventListener('click', exportVideo);
$('gif-btn').addEventListener('click', exportGif);
