const videoEl    = document.getElementById('video');
const canvasEl   = document.getElementById('canvas');
const scanEl     = document.getElementById('scan-canvas');
const ctx        = canvasEl.getContext('2d', { alpha: true, desynchronized: true });
const scanCtx    = scanEl.getContext('2d', { alpha: true });
const loaderEl   = document.getElementById('loader');
const loaderTxt  = document.getElementById('loader-text');
const retryBtn   = document.getElementById('retry-btn');
const statusEl   = document.getElementById('status');
const statusTxt  = document.getElementById('status-text');
const handCount  = document.getElementById('hand-count');
const stageEl    = document.querySelector('.stage');

const btnHand     = document.getElementById('toggle-hand');
const btnFace     = document.getElementById('toggle-face');
const btnSkeleton = document.getElementById('toggle-skeleton');
const btnGlow     = document.getElementById('toggle-glow');
const btnTrail    = document.getElementById('toggle-trail');
const btnMirror   = document.getElementById('toggle-mirror');

const settings = {
  hand: true,
  face: false,
  skeleton: true,
  glow: true,
  trail: true,
  mirror: true,
};

stageEl.classList.add('mirror');

const HAND_COLORS = {
  Left:  { primary: '#00e0ff', secondary: '#7af6ff' },
  Right: { primary: '#ff37c7', secondary: '#ffa6e6' },
};
const FACE_COLOR = { primary: '#2ee37e', secondary: '#a8ffd1' };
const FINGER_TIPS_SET = new Set([4, 8, 12, 16, 20]);

const trailPoints = [];
const MAX_TRAIL = 24;

let latestHands = null;
let latestFace  = null;
let frameTimes  = [];
let lastFps     = 0;

let firstDetectionAt = 0;
let scanStart = performance.now();
let scanning = true;

function setupCanvas() {
  const rect = stageEl.getBoundingClientRect();
  for (const c of [canvasEl, scanEl]) {
    c.width  = rect.width;
    c.height = rect.height;
    c.style.width  = rect.width + 'px';
    c.style.height = rect.height + 'px';
  }
}
window.addEventListener('resize', setupCanvas);
window.addEventListener('orientationchange', () => setTimeout(setupCanvas, 200));
setupCanvas();

const sprites = {};
function makeSprite(color, glowColor, size, withGlow) {
  const c = document.createElement('canvas');
  c.width = c.height = size * 2;
  const x = c.getContext('2d');
  const cx = size, cy = size;
  if (withGlow) {
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, size);
    g.addColorStop(0, glowColor + 'cc');
    g.addColorStop(0.5, glowColor + '40');
    g.addColorStop(1, glowColor + '00');
    x.fillStyle = g;
    x.fillRect(0, 0, size * 2, size * 2);
  }
  const r = withGlow ? size * 0.45 : size * 0.7;
  const grad = x.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.5, glowColor);
  grad.addColorStop(1, color);
  x.fillStyle = grad;
  x.beginPath();
  x.arc(cx, cy, r, 0, Math.PI * 2);
  x.fill();
  return c;
}

function buildSprites() {
  for (const hand of ['Left', 'Right']) {
    const c = HAND_COLORS[hand];
    sprites[hand] = {
      tip:       makeSprite(c.primary, c.secondary, 22, true),
      tipFlat:   makeSprite(c.primary, c.secondary, 10, false),
      joint:     makeSprite(c.primary, c.secondary, 12, true),
      jointFlat: makeSprite(c.primary, c.secondary, 6, false),
    };
  }
  sprites.Face = {
    dot:     makeSprite(FACE_COLOR.primary, FACE_COLOR.secondary, 8, true),
    dotFlat: makeSprite(FACE_COLOR.primary, FACE_COLOR.secondary, 4, false),
    scan:    makeSprite('#00e0ff', '#7af6ff', 6, true),
  };
}
buildSprites();

function drawTrail() {
  if (!settings.trail || trailPoints.length === 0) return;
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < trailPoints.length; i++) {
    const p = trailPoints[i];
    const age = (performance.now() - p.t) / 700;
    if (age >= 1) continue;
    const alpha = (1 - age) * 0.9;
    const size = 14 * (1 - age * 0.4);
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprites[p.hand].tip, p.x - size, p.y - size, size * 2, size * 2);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function pruneTrail() {
  const now = performance.now();
  while (trailPoints.length && now - trailPoints[0].t > 700) trailPoints.shift();
  while (trailPoints.length > MAX_TRAIL) trailPoints.shift();
}

function getCoverTransform() {
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const cw = canvasEl.width;
  const ch = canvasEl.height;
  if (!vw || !vh) return { sx: cw, sy: ch, ox: 0, oy: 0 };

  const videoAspect  = vw / vh;
  const canvasAspect = cw / ch;
  let drawW, drawH, ox, oy;
  if (videoAspect > canvasAspect) {
    drawH = ch;
    drawW = ch * videoAspect;
    ox = (cw - drawW) / 2;
    oy = 0;
  } else {
    drawW = cw;
    drawH = cw / videoAspect;
    ox = 0;
    oy = (ch - drawH) / 2;
  }
  return { sx: drawW, sy: drawH, ox, oy };
}

function px(lm, t) { return lm.x * t.sx + t.ox; }
function py(lm, t) { return lm.y * t.sy + t.oy; }

function drawConnections(landmarks, conns, t, color, thickness, glowColor) {
  if (settings.glow && glowColor) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = thickness * 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const pair of conns) {
      const a = landmarks[pair[0]];
      const b = landmarks[pair[1]];
      if (!a || !b) continue;
      ctx.moveTo(px(a, t), py(a, t));
      ctx.lineTo(px(b, t), py(b, t));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const pair of conns) {
    const a = landmarks[pair[0]];
    const b = landmarks[pair[1]];
    if (!a || !b) continue;
    ctx.moveTo(px(a, t), py(a, t));
    ctx.lineTo(px(b, t), py(b, t));
  }
  ctx.stroke();
}

function drawHand(landmarks, handedness, t) {
  const colors = HAND_COLORS[handedness] || HAND_COLORS.Left;
  const set = sprites[handedness] || sprites.Left;

  if (settings.skeleton && window.HAND_CONNECTIONS) {
    drawConnections(landmarks, window.HAND_CONNECTIONS, t,
      '#ffffff', 2.5, colors.primary);
  }

  const tipSprite   = settings.glow ? set.tip   : set.tipFlat;
  const jointSprite = settings.glow ? set.joint : set.jointFlat;
  const tipSize   = settings.glow ? 22 : 10;
  const jointSize = settings.glow ? 12 : 6;

  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i];
    const x = px(lm, t);
    const y = py(lm, t);
    const isTip = FINGER_TIPS_SET.has(i);
    const s = isTip ? tipSize : jointSize;
    const sprite = isTip ? tipSprite : jointSprite;
    ctx.drawImage(sprite, x - s, y - s, s * 2, s * 2);
    if (isTip && settings.trail) {
      trailPoints.push({ x, y, t: performance.now(), hand: handedness });
    }
  }

  const palm = landmarks[9];
  ctx.font = '700 14px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = colors.secondary;
  ctx.textAlign = 'center';
  ctx.fillText(handedness.toUpperCase(), px(palm, t), py(palm, t) - 34);
}

function drawFace(landmarks, t) {
  if (settings.skeleton && window.FACEMESH_TESSELATION) {
    ctx.globalAlpha = 0.22;
    drawConnections(landmarks, window.FACEMESH_TESSELATION, t,
      FACE_COLOR.primary, 0.7, null);
    ctx.globalAlpha = 1;
  }

  const contourSets = [
    window.FACEMESH_FACE_OVAL,
    window.FACEMESH_LIPS,
    window.FACEMESH_LEFT_EYE,
    window.FACEMESH_RIGHT_EYE,
    window.FACEMESH_LEFT_EYEBROW,
    window.FACEMESH_RIGHT_EYEBROW,
    window.FACEMESH_LEFT_IRIS,
    window.FACEMESH_RIGHT_IRIS,
  ];
  for (const cs of contourSets) {
    if (!cs) continue;
    drawConnections(landmarks, cs, t, '#ffffff', 2, FACE_COLOR.primary);
  }

  const irisDot = settings.glow ? sprites.Face.dot : sprites.Face.dotFlat;
  const irisSize = settings.glow ? 8 : 4;
  const keyIndices = [468, 473, 1, 61, 291, 199, 10];
  for (const i of keyIndices) {
    if (!landmarks[i]) continue;
    const x = px(landmarks[i], t);
    const y = py(landmarks[i], t);
    ctx.drawImage(irisDot, x - irisSize, y - irisSize, irisSize * 2, irisSize * 2);
  }

  if (landmarks[10]) {
    ctx.font = '700 14px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = FACE_COLOR.secondary;
    ctx.textAlign = 'center';
    ctx.fillText('FACE', px(landmarks[10], t), py(landmarks[10], t) - 14);
  }
}

function drawScanOverlay() {
  const w = scanEl.width;
  const h = scanEl.height;
  scanCtx.clearRect(0, 0, w, h);

  const t = (performance.now() - scanStart) / 1000;

  // Center face-shaped guide oval (estimate of where face will be)
  const cx = w * 0.5;
  const cy = h * 0.45;
  const rx = Math.min(w, h) * 0.22;
  const ry = rx * 1.3;

  // Guide oval
  scanCtx.save();
  scanCtx.strokeStyle = 'rgba(0, 224, 255, 0.45)';
  scanCtx.lineWidth = 2;
  scanCtx.setLineDash([8, 8]);
  scanCtx.lineDashOffset = -t * 30;
  scanCtx.beginPath();
  scanCtx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  scanCtx.stroke();
  scanCtx.setLineDash([]);
  scanCtx.restore();

  // Animated scan line moving up/down through the oval
  const scanY = cy + Math.sin(t * 2) * ry;
  const scanGrad = scanCtx.createLinearGradient(0, scanY - 30, 0, scanY + 30);
  scanGrad.addColorStop(0, 'rgba(0, 224, 255, 0)');
  scanGrad.addColorStop(0.5, 'rgba(0, 224, 255, 0.55)');
  scanGrad.addColorStop(1, 'rgba(0, 224, 255, 0)');
  scanCtx.save();
  scanCtx.beginPath();
  scanCtx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  scanCtx.clip();
  scanCtx.fillStyle = scanGrad;
  scanCtx.fillRect(cx - rx, scanY - 30, rx * 2, 60);
  scanCtx.restore();

  // Animated dots orbiting the oval
  scanCtx.globalCompositeOperation = 'lighter';
  const dotCount = 28;
  for (let i = 0; i < dotCount; i++) {
    const angle = (i / dotCount) * Math.PI * 2 + t * 0.6;
    const pulse = 0.7 + 0.3 * Math.sin(t * 3 + i);
    const dx = cx + Math.cos(angle) * rx * pulse;
    const dy = cy + Math.sin(angle) * ry * pulse;
    scanCtx.globalAlpha = 0.3 + 0.7 * pulse;
    scanCtx.drawImage(sprites.Face.scan, dx - 6, dy - 6, 12, 12);
  }

  // Random "scanning" particles inside oval
  const particles = 18;
  for (let i = 0; i < particles; i++) {
    const seed = (i + 1) * 137.5;
    const px2 = cx + Math.cos(seed + t * 1.5) * rx * 0.6 * Math.sin(t + i);
    const py2 = cy + Math.sin(seed + t * 1.2) * ry * 0.6 * Math.cos(t + i);
    scanCtx.globalAlpha = 0.4 + 0.4 * Math.sin(t * 2 + i);
    scanCtx.drawImage(sprites.Face.scan, px2 - 4, py2 - 4, 8, 8);
  }
  scanCtx.globalAlpha = 1;
  scanCtx.globalCompositeOperation = 'source-over';

  // Scanning text under the oval
  scanCtx.font = '600 13px "Segoe UI", system-ui, sans-serif';
  scanCtx.textAlign = 'center';
  const dots = '.'.repeat((Math.floor(t * 2) % 4));
  scanCtx.fillStyle = 'rgba(0, 224, 255, 0.85)';
  scanCtx.fillText(`Analyzing${dots}`, cx, cy + ry + 28);
}

function updateFps() {
  const now = performance.now();
  frameTimes.push(now);
  while (frameTimes.length && now - frameTimes[0] > 1000) frameTimes.shift();
  lastFps = frameTimes.length;
}

function setStatus(state, text) {
  statusEl.classList.remove('live', 'scanning');
  if (state) statusEl.classList.add(state);
  statusTxt.textContent = text;
}

function maybeMarkDetected() {
  const faces = latestFace?.multiFaceLandmarks || [];
  const haveFace = settings.face && faces.length > 0;

  if (!settings.face) {
    firstDetectionAt = 0;
    scanning = false;
    scanEl.classList.remove('active');
    return;
  }

  if (haveFace && !firstDetectionAt) {
    firstDetectionAt = performance.now();
  }
  if (firstDetectionAt) {
    const since = performance.now() - firstDetectionAt;
    scanning = since < 500;
  } else {
    scanning = true;
  }

  scanEl.classList.toggle('active', scanning);
}

function render() {
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  const t = getCoverTransform();

  pruneTrail();
  drawTrail();

  let count = 0;
  if (settings.hand && latestHands) {
    const handsArr = latestHands.multiHandLandmarks || [];
    const handedness = latestHands.multiHandedness || [];
    count = handsArr.length;
    for (let i = 0; i < handsArr.length; i++) {
      const raw = handedness[i]?.label || 'Left';
      const label = raw === 'Left' ? 'Right' : 'Left';
      drawHand(handsArr[i], label, t);
    }
  }
  handCount.textContent = count;

  if (settings.face && latestFace) {
    const faces = latestFace.multiFaceLandmarks || [];
    for (const face of faces) drawFace(face, t);
  }

  maybeMarkDetected();
  if (scanning && settings.face) {
    drawScanOverlay();
  } else {
    scanCtx.clearRect(0, 0, scanEl.width, scanEl.height);
  }

  updateFps();
  if (settings.face && scanning) {
    setStatus('scanning', 'Analyzing…');
  } else if (settings.hand || settings.face) {
    setStatus('live', `Live · ${lastFps} fps`);
  } else {
    setStatus(null, 'Idle');
  }
  requestAnimationFrame(render);
}

function showLoaderError(msg, allowRetry) {
  loaderEl.classList.remove('hidden');
  loaderTxt.textContent = msg;
  retryBtn.classList.toggle('hidden', !allowRetry);
}

if (typeof window.Hands === 'undefined' || typeof window.FaceMesh === 'undefined' || typeof window.Camera === 'undefined') {
  showLoaderError('Failed to load MediaPipe libraries from CDN. Check your connection and reload.', true);
}

let hands, faceMesh, camera;
try {
  hands = new Hands({
    locateFile: (file) =>
      `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`,
  });
  hands.setOptions({
    maxNumHands: 2,
    modelComplexity: 1,
    minDetectionConfidence: 0.6,
    minTrackingConfidence: 0.6,
    selfieMode: false,
  });
  hands.onResults((r) => { latestHands = r; });

  faceMesh = new FaceMesh({
    locateFile: (file) =>
      `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/${file}`,
  });
  faceMesh.setOptions({
    maxNumFaces: 2,
    refineLandmarks: true,
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  faceMesh.onResults((r) => { latestFace = r; });
} catch (e) {
  console.error('MediaPipe init failed:', e);
  showLoaderError('Could not initialize MediaPipe: ' + (e.message || e), true);
}

let processing = false;

function isMobile() {
  return /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');
}

function startCamera() {
  loaderEl.classList.remove('hidden');
  retryBtn.classList.add('hidden');
  loaderTxt.textContent = 'Requesting camera access…';

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showLoaderError('This browser does not support camera access. Try Chrome, Edge, Safari, or Firefox.', false);
    return;
  }

  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showLoaderError('Camera access requires HTTPS. Open this site over https:// or on localhost.', false);
    return;
  }

  const w = isMobile() ? 360 : 480;
  const h = isMobile() ? 480 : 360;

  camera = new Camera(videoEl, {
    onFrame: async () => {
      if (processing) return;
      processing = true;
      try {
        const tasks = [];
        if (settings.hand) tasks.push(hands.send({ image: videoEl }));
        if (settings.face) tasks.push(faceMesh.send({ image: videoEl }));
        await Promise.all(tasks);
      } catch (e) {
        console.warn('frame processing error', e);
      } finally {
        processing = false;
      }
    },
    facingMode: 'user',
    width: w,
    height: h,
  });

  camera.start()
    .then(() => {
      loaderEl.classList.add('hidden');
      scanStart = performance.now();
      firstDetectionAt = 0;
      setStatus('scanning', 'Analyzing…');
      requestAnimationFrame(render);
    })
    .catch((err) => {
      console.error('camera.start failed:', err);
      const msg = err && err.name === 'NotAllowedError'
        ? 'Camera permission denied. Click the camera icon in the address bar and allow access.'
        : 'Camera access failed: ' + (err?.message || err);
      showLoaderError(msg, true);
    });
}

retryBtn.addEventListener('click', () => {
  if (camera) {
    try { camera.stop && camera.stop(); } catch (_) {}
  }
  startCamera();
});

if (hands && faceMesh) startCamera();

function bindToggle(btn, key, onChange) {
  btn.addEventListener('click', () => {
    settings[key] = !settings[key];
    btn.classList.toggle('active', settings[key]);
    if (onChange) onChange();
  });
}

bindToggle(btnHand, 'hand', () => {
  if (!settings.hand) latestHands = null;
  firstDetectionAt = 0;
});
bindToggle(btnFace, 'face', () => {
  if (!settings.face) latestFace = null;
  firstDetectionAt = 0;
});
bindToggle(btnSkeleton, 'skeleton');
bindToggle(btnGlow, 'glow');
bindToggle(btnTrail, 'trail', () => {
  if (!settings.trail) trailPoints.length = 0;
});
bindToggle(btnMirror, 'mirror', () => {
  stageEl.classList.toggle('mirror', settings.mirror);
});

[btnHand, btnFace, btnSkeleton, btnGlow, btnTrail, btnMirror].forEach((b) => {
  const k = b.id.replace('toggle-', '');
  b.classList.toggle('active', !!settings[k]);
});
