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
const countNum   = document.getElementById('count-num');
const countLabel = document.getElementById('count-label');
const watchEl    = document.getElementById('watch-timer');
const watchTimeEl = document.getElementById('watch-time');
const stageEl    = document.querySelector('.stage');
const camSwitch  = document.getElementById('cam-switch');

const btnHand     = document.getElementById('toggle-hand');
const btnFace     = document.getElementById('toggle-face');
const btnBody     = document.getElementById('toggle-body');
const btnObject   = document.getElementById('toggle-object');
const btnZone     = document.getElementById('toggle-zone');
const btnTurbo    = document.getElementById('toggle-turbo');
const roiEl       = document.getElementById('roi');
const btnSkeleton = document.getElementById('toggle-skeleton');
const btnGlow     = document.getElementById('toggle-glow');
const btnTrail    = document.getElementById('toggle-trail');
const btnMirror   = document.getElementById('toggle-mirror');

function isMobile() {
  return /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');
}
const MOBILE = isMobile();

const settings = {
  hand: true,
  face: false,
  body: false,
  object: false,
  zone: false,
  turbo: true,
  skeleton: true,
  glow: !MOBILE,
  trail: !MOBILE,
  mirror: true,
};

// ROI stored as fractions of the stage (0..1). Edited by user dragging.
const roi = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };

stageEl.classList.add('mirror');

const HAND_COLORS = {
  Left:  { primary: '#00e0ff', secondary: '#7af6ff' },
  Right: { primary: '#ff37c7', secondary: '#ffa6e6' },
};
const FACE_COLOR = { primary: '#2ee37e', secondary: '#a8ffd1' };
const BODY_COLOR = { primary: '#ffb13b', secondary: '#ffd98a' };
const OBJECT_PALETTE = [
  '#00e0ff', '#ff37c7', '#2ee37e', '#ffb13b',
  '#a78bfa', '#f87171', '#34d399', '#60a5fa',
  '#fbbf24', '#f472b6',
];
const FINGER_TIPS_SET = new Set([4, 8, 12, 16, 20]);

const trailPoints = [];
const MAX_TRAIL = 24;

let latestHands   = null;
let latestFace    = null;
let latestPose    = null;
let latestObjects = [];
let frameTimes    = [];
let lastFps       = 0;

let firstDetectionAt = 0;
let scanStart = performance.now();
let scanning = true;

// Watch-time tracker: accumulates how long a face has been visible while
// face mode is on. Pauses when no face is detected; small grace window
// keeps the timer steady through brief detection drop-outs.
let watchAccumMs = 0;
let watchStartedAt = 0;   // 0 = not currently in a watching session
let watchLastSeenAt = 0;
const WATCH_GRACE_MS = 700;

let currentFacing = 'user';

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
  sprites.Body = {
    joint:     makeSprite(BODY_COLOR.primary, BODY_COLOR.secondary, 14, true),
    jointFlat: makeSprite(BODY_COLOR.primary, BODY_COLOR.secondary, 7, false),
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
  if (!vw || !vh) return { sx: cw, sy: ch, ox: 0, oy: 0, vw: 0, vh: 0 };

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
  return { sx: drawW, sy: drawH, ox, oy, vw, vh };
}

function px(lm, t) { return lm.x * t.sx + t.ox; }
function py(lm, t) { return lm.y * t.sy + t.oy; }

// Draw text that stays readable even when the canvas is CSS-mirrored.
// align: 'left' | 'center' | 'right' — anchors at canvasX in the same way as
// the equivalent ctx.textAlign would when un-mirrored.
function drawText(text, canvasX, canvasY, align) {
  if (!settings.mirror) {
    ctx.textAlign = align || 'left';
    ctx.fillText(text, canvasX, canvasY);
    return;
  }
  const w = ctx.measureText(text).width;
  let originX;
  if (align === 'right')        originX = canvasX;
  else if (align === 'center')  originX = canvasX + w / 2;
  else /* left / default */     originX = canvasX + w;

  ctx.save();
  ctx.translate(originX, 0);
  ctx.scale(-1, 1);
  ctx.textAlign = 'left';
  ctx.fillText(text, 0, canvasY);
  ctx.restore();
}

// Is a canvas-space point inside the current Zone? Accounts for mirror.
// When zone is off, everything is "inside".
function pointInZone(canvasX, canvasY) {
  if (!settings.zone) return true;
  const visX = settings.mirror ? canvasEl.width - canvasX : canvasX;
  const zx = roi.x * canvasEl.width;
  const zy = roi.y * canvasEl.height;
  const zw = roi.w * canvasEl.width;
  const zh = roi.h * canvasEl.height;
  return visX >= zx && visX <= zx + zw && canvasY >= zy && canvasY <= zy + zh;
}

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
  drawText(handedness.toUpperCase(), px(palm, t), py(palm, t) - 34, 'center');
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
    drawText('FACE', px(landmarks[10], t), py(landmarks[10], t) - 14, 'center');
  }
}

function drawPose(landmarks, t) {
  if (!landmarks) return;

  if (settings.skeleton && window.POSE_CONNECTIONS) {
    drawConnections(landmarks, window.POSE_CONNECTIONS, t,
      '#ffffff', 3, BODY_COLOR.primary);
  }

  const jointSprite = settings.glow ? sprites.Body.joint : sprites.Body.jointFlat;
  const jointSize   = settings.glow ? 14 : 7;

  // Skip face mini-points (0..10) — face module already renders them when active.
  for (let i = 11; i < landmarks.length; i++) {
    const lm = landmarks[i];
    if (!lm || (lm.visibility !== undefined && lm.visibility < 0.4)) continue;
    const x = px(lm, t);
    const y = py(lm, t);
    ctx.drawImage(jointSprite, x - jointSize, y - jointSize, jointSize * 2, jointSize * 2);
  }

  const head = landmarks[0];
  if (head) {
    ctx.font = '700 14px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = BODY_COLOR.secondary;
    drawText('BODY', px(head, t), py(head, t) - 28, 'center');
  }
}

function colorForClass(cls) {
  let h = 0;
  for (let i = 0; i < cls.length; i++) h = (h * 31 + cls.charCodeAt(i)) >>> 0;
  return OBJECT_PALETTE[h % OBJECT_PALETTE.length];
}

function drawObjects(predictions, t) {
  if (!predictions || !predictions.length) return 0;
  const vw = t.vw, vh = t.vh;
  if (!vw || !vh) return 0;

  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
  ctx.textBaseline = 'top';

  // Zone rect in canvas coords. The zone box is drawn as a non-mirrored DOM
  // overlay, so its visual X = canvasW - canvasX when mirror is on.
  let zoneRect = null;
  if (settings.zone) {
    const zx = roi.x * canvasEl.width;
    const zy = roi.y * canvasEl.height;
    const zw = roi.w * canvasEl.width;
    const zh = roi.h * canvasEl.height;
    zoneRect = { x: zx, y: zy, w: zw, h: zh };
  }

  let shown = 0;
  for (const p of predictions) {
    const [bx, by, bw, bh] = p.bbox;
    const x = (bx / vw) * t.sx + t.ox;
    const y = (by / vh) * t.sy + t.oy;
    const w = (bw / vw) * t.sx;
    const h = (bh / vh) * t.sy;
    const color = colorForClass(p.class);

    if (zoneRect) {
      // Convert bbox center to the same screen-space the zone lives in.
      let visCenterX = x + w / 2;
      const visCenterY = y + h / 2;
      if (settings.mirror) visCenterX = canvasEl.width - visCenterX;
      if (visCenterX < zoneRect.x || visCenterX > zoneRect.x + zoneRect.w ||
          visCenterY < zoneRect.y || visCenterY > zoneRect.y + zoneRect.h) {
        continue;
      }
    }
    shown++;

    if (settings.glow) {
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 18;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    } else {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);
    }

    const label = `${p.class} ${(p.score * 100) | 0}%`;
    const padX = 6, padY = 4;
    const textW = ctx.measureText(label).width;
    const tagW = textW + padX * 2;
    const tagH = 20;
    let tagY = y - tagH - 2;
    if (tagY < 0) tagY = y + 2;

    // The tag rectangle hugs the top-left of the bbox visually. Under mirror,
    // canvas-X gets reflected, so place the tag rect at canvasW - x - tagW so
    // its visible position is the same [x, x+tagW] as the un-mirrored case.
    const tagX = settings.mirror ? (canvasEl.width - x - tagW) : x;
    ctx.fillStyle = color;
    ctx.fillRect(tagX, tagY, tagW, tagH);
    ctx.fillStyle = '#000';
    // drawText with align='left' under mirror renders so its visible left edge
    // is at (canvasW - labelX - textW). We want that to equal (x + padX).
    const labelX = settings.mirror
      ? (canvasEl.width - x - padX - textW)
      : (x + padX);
    drawText(label, labelX, tagY + padY, 'left');
  }
  return shown;
}

let lastShownObjects = 0;

function drawScanOverlay() {
  const w = scanEl.width;
  const h = scanEl.height;
  scanCtx.clearRect(0, 0, w, h);

  const t = (performance.now() - scanStart) / 1000;

  const cx = w * 0.5;
  const cy = h * 0.45;
  const rx = Math.min(w, h) * 0.22;
  const ry = rx * 1.3;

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
  scanCtx.globalAlpha = 1;
  scanCtx.globalCompositeOperation = 'source-over';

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

function formatWatchTime(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => n.toString().padStart(2, '0');
  if (h) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

function updateWatchTimer() {
  const now = performance.now();

  if (!settings.face) {
    if (watchStartedAt) {
      watchAccumMs += (watchLastSeenAt || now) - watchStartedAt;
      watchStartedAt = 0;
    }
    watchEl.classList.add('hidden');
    return;
  }
  watchEl.classList.remove('hidden');

  const faces = (latestFace && latestFace.multiFaceLandmarks) || [];
  const facePresent = faces.length > 0;

  if (facePresent) {
    watchLastSeenAt = now;
    if (!watchStartedAt) watchStartedAt = now;
  } else if (watchStartedAt && (now - watchLastSeenAt) > WATCH_GRACE_MS) {
    watchAccumMs += watchLastSeenAt - watchStartedAt;
    watchStartedAt = 0;
  }
  watchEl.classList.toggle('watching', facePresent);

  let displayMs = watchAccumMs;
  if (watchStartedAt) {
    displayMs += (facePresent ? now : watchLastSeenAt) - watchStartedAt;
  }
  watchTimeEl.textContent = formatWatchTime(displayMs);
}

function resetWatchTimer() {
  watchAccumMs = 0;
  watchStartedAt = 0;
  watchLastSeenAt = 0;
  watchEl.classList.remove('watching');
  watchTimeEl.textContent = '0:00';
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

// Per-frame visible counts (post-zone-filter).
const shown = { hands: 0, faces: 0, body: 0, objects: 0 };

function updateCounter() {
  // Choose what counter to show based on what's enabled (priority order).
  if (settings.object) {
    const n = shown.objects;
    countNum.textContent = n;
    countLabel.textContent = n === 1 ? 'object' : 'objects';
  } else if (settings.body) {
    countNum.textContent = shown.body;
    countLabel.textContent = 'body';
  } else if (settings.hand) {
    countNum.textContent = shown.hands;
    countLabel.textContent = '/ 2 hands';
  } else if (settings.face) {
    countNum.textContent = shown.faces;
    countLabel.textContent = shown.faces === 1 ? 'face' : 'faces';
  } else {
    countNum.textContent = 0;
    countLabel.textContent = 'idle';
  }
}

function render() {
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  const t = getCoverTransform();

  pruneTrail();
  drawTrail();

  shown.hands = shown.faces = shown.body = shown.objects = 0;

  if (settings.body && latestPose?.poseLandmarks) {
    const lm = latestPose.poseLandmarks;
    // Use torso center (avg of shoulders 11/12 and hips 23/24) as anchor.
    const anchors = [lm[11], lm[12], lm[23], lm[24]].filter(Boolean);
    let inside = true;
    if (settings.zone && anchors.length) {
      const ax = anchors.reduce((s, p) => s + px(p, t), 0) / anchors.length;
      const ay = anchors.reduce((s, p) => s + py(p, t), 0) / anchors.length;
      inside = pointInZone(ax, ay);
    }
    if (inside) {
      drawPose(lm, t);
      shown.body = 1;
    }
  }

  if (settings.hand && latestHands) {
    const handsArr = latestHands.multiHandLandmarks || [];
    const handedness = latestHands.multiHandedness || [];
    for (let i = 0; i < handsArr.length; i++) {
      const lms = handsArr[i];
      // Use the palm (landmark 9) as anchor.
      if (settings.zone && lms[9] && !pointInZone(px(lms[9], t), py(lms[9], t))) continue;
      const raw = handedness[i]?.label || 'Left';
      const label = (currentFacing === 'user' && settings.mirror)
        ? (raw === 'Left' ? 'Right' : 'Left')
        : raw;
      drawHand(lms, label, t);
      shown.hands++;
    }
  }

  if (settings.face && latestFace) {
    const faces = latestFace.multiFaceLandmarks || [];
    for (const face of faces) {
      // Use nose tip (landmark 1) as anchor.
      if (settings.zone && face[1] && !pointInZone(px(face[1], t), py(face[1], t))) continue;
      drawFace(face, t);
      shown.faces++;
    }
  }

  if (settings.object && latestObjects.length) {
    shown.objects = drawObjects(latestObjects, t) || 0;
  }

  updateCounter();
  updateWatchTimer();

  maybeMarkDetected();
  if (scanning && settings.face) {
    drawScanOverlay();
  } else {
    scanCtx.clearRect(0, 0, scanEl.width, scanEl.height);
  }

  updateFps();
  if (settings.face && scanning) {
    setStatus('scanning', 'Analyzing…');
  } else if (settings.hand || settings.face || settings.body || settings.object) {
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

if (typeof window.Hands === 'undefined' ||
    typeof window.FaceMesh === 'undefined' ||
    typeof window.Pose === 'undefined' ||
    typeof window.Camera === 'undefined') {
  showLoaderError('Failed to load MediaPipe libraries from CDN. Check your connection and reload.', true);
}

let hands, faceMesh, pose, camera;
let cocoModel = null;
let cocoLoading = null;

function modelComplexity() {
  // Turbo = lightest models. Mobile defaults to lightest regardless.
  if (settings.turbo || MOBILE) return 0;
  return 1;
}

try {
  hands = new Hands({
    locateFile: (file) =>
      `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`,
  });
  hands.setOptions({
    maxNumHands: 2,
    modelComplexity: modelComplexity(),
    minDetectionConfidence: 0.6,
    minTrackingConfidence: 0.5,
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

  pose = new Pose({
    locateFile: (file) =>
      `https://cdn.jsdelivr.net/npm/@mediapipe/pose@0.5.1675469404/${file}`,
  });
  pose.setOptions({
    modelComplexity: modelComplexity(),
    smoothLandmarks: true,
    enableSegmentation: false,
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  pose.onResults((r) => { latestPose = r; });
} catch (e) {
  console.error('MediaPipe init failed:', e);
  showLoaderError('Could not initialize MediaPipe: ' + (e.message || e), true);
}

function loadCocoModel() {
  if (cocoModel || cocoLoading) return cocoLoading || Promise.resolve(cocoModel);
  if (!window.cocoSsd) {
    return Promise.reject(new Error('COCO-SSD library not loaded'));
  }
  // lite_mobilenet_v2 is the smallest/fastest variant — best for mobile.
  cocoLoading = cocoSsd.load({ base: 'lite_mobilenet_v2' })
    .then((m) => { cocoModel = m; cocoLoading = null; return m; })
    .catch((err) => { cocoLoading = null; throw err; });
  return cocoLoading;
}

let processing = false;
let cocoBusy = false;
let frameCounter = 0;

async function onFrame() {
  if (processing) return;
  processing = true;
  try {
    const tasks = [];
    if (settings.hand) tasks.push(hands.send({ image: videoEl }));
    if (settings.face) tasks.push(faceMesh.send({ image: videoEl }));
    if (settings.body) tasks.push(pose.send({ image: videoEl }));
    if (tasks.length) await Promise.all(tasks);

    // Run object detection on a slower cadence — it's the heaviest model.
    if (settings.object && cocoModel && !cocoBusy) {
      frameCounter++;
      const stride = settings.turbo || MOBILE ? 4 : 2;
      if (frameCounter % stride === 0) {
        cocoBusy = true;
        cocoModel.detect(videoEl, 20, 0.5)
          .then((preds) => { latestObjects = preds; })
          .catch((e) => console.warn('coco detect error', e))
          .finally(() => { cocoBusy = false; });
      }
    }
  } catch (e) {
    console.warn('frame processing error', e);
  } finally {
    processing = false;
  }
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

  // Lower res = faster inference. Turbo / mobile drops further.
  const fast = settings.turbo || MOBILE;
  const w = fast ? 320 : 480;
  const h = fast ? 240 : 360;

  camera = new Camera(videoEl, {
    onFrame,
    facingMode: currentFacing,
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

async function switchCamera() {
  currentFacing = currentFacing === 'user' ? 'environment' : 'user';
  // Front cam mirrors naturally; rear cam should NOT mirror.
  const wantMirror = currentFacing === 'user';
  settings.mirror = wantMirror;
  stageEl.classList.toggle('mirror', wantMirror);
  btnMirror.classList.toggle('active', wantMirror);

  loaderEl.classList.remove('hidden');
  loaderTxt.textContent = 'Switching camera…';
  retryBtn.classList.add('hidden');

  try {
    if (camera && camera.stop) await camera.stop();
  } catch (_) {}
  try {
    const stream = videoEl.srcObject;
    if (stream && stream.getTracks) stream.getTracks().forEach((t) => t.stop());
    videoEl.srcObject = null;
  } catch (_) {}

  startCamera();
}

retryBtn.addEventListener('click', () => {
  if (camera) {
    try { camera.stop && camera.stop(); } catch (_) {}
  }
  startCamera();
});

camSwitch.addEventListener('click', () => {
  camSwitch.classList.add('spinning');
  setTimeout(() => camSwitch.classList.remove('spinning'), 600);
  switchCamera();
});

if (hands && faceMesh && pose) startCamera();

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
  resetWatchTimer();
});
bindToggle(btnBody, 'body', () => {
  if (!settings.body) latestPose = null;
});
bindToggle(btnObject, 'object', () => {
  if (settings.object) {
    if (!cocoModel) {
      btnObject.classList.add('loading');
      loadCocoModel()
        .then(() => { btnObject.classList.remove('loading'); })
        .catch((e) => {
          console.error('COCO model load failed', e);
          btnObject.classList.remove('loading');
          settings.object = false;
          btnObject.classList.remove('active');
          alert('Object detection model failed to load. Check your connection.');
        });
    }
  } else {
    latestObjects = [];
  }
});

bindToggle(btnZone, 'zone', () => {
  roiEl.classList.toggle('hidden', !settings.zone);
  if (settings.zone) updateRoiDom();
});

function updateRoiDom() {
  roiEl.style.left   = (roi.x * 100) + '%';
  roiEl.style.top    = (roi.y * 100) + '%';
  roiEl.style.width  = (roi.w * 100) + '%';
  roiEl.style.height = (roi.h * 100) + '%';
}
updateRoiDom();

// --- ROI drag / resize -----------------------------------------------------
const MIN_ROI = 0.08; // minimum size as fraction of stage
let drag = null;

function pointerPos(e) {
  const r = stageEl.getBoundingClientRect();
  return {
    fx: (e.clientX - r.left) / r.width,
    fy: (e.clientY - r.top) / r.height,
  };
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

roiEl.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const handle = e.target.closest('.roi-handle');
  const start = pointerPos(e);
  drag = {
    mode: handle ? handle.dataset.handle : 'move',
    startX: start.fx,
    startY: start.fy,
    origin: { ...roi },
    pointerId: e.pointerId,
  };
  roiEl.setPointerCapture(e.pointerId);
});

roiEl.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = pointerPos(e);
  const dx = p.fx - drag.startX;
  const dy = p.fy - drag.startY;
  const o = drag.origin;

  if (drag.mode === 'move') {
    roi.x = clamp(o.x + dx, 0, 1 - o.w);
    roi.y = clamp(o.y + dy, 0, 1 - o.h);
  } else {
    let x = o.x, y = o.y, w = o.w, h = o.h;
    if (drag.mode.includes('e')) w = clamp(o.w + dx, MIN_ROI, 1 - o.x);
    if (drag.mode.includes('s')) h = clamp(o.h + dy, MIN_ROI, 1 - o.y);
    if (drag.mode.includes('w')) {
      const newX = clamp(o.x + dx, 0, o.x + o.w - MIN_ROI);
      w = o.w + (o.x - newX);
      x = newX;
    }
    if (drag.mode.includes('n')) {
      const newY = clamp(o.y + dy, 0, o.y + o.h - MIN_ROI);
      h = o.h + (o.y - newY);
      y = newY;
    }
    roi.x = x; roi.y = y; roi.w = w; roi.h = h;
  }
  updateRoiDom();
});

function endDrag(e) {
  if (!drag) return;
  try { roiEl.releasePointerCapture(drag.pointerId); } catch (_) {}
  drag = null;
}
roiEl.addEventListener('pointerup', endDrag);
roiEl.addEventListener('pointercancel', endDrag);
roiEl.addEventListener('lostpointercapture', endDrag);

window.addEventListener('resize', updateRoiDom);
// --------------------------------------------------------------------------
bindToggle(btnTurbo, 'turbo', () => {
  // Re-tune model options for new speed mode.
  try {
    hands.setOptions({ modelComplexity: modelComplexity() });
    pose.setOptions({ modelComplexity: modelComplexity() });
  } catch (_) {}
});
bindToggle(btnSkeleton, 'skeleton');
bindToggle(btnGlow, 'glow');
bindToggle(btnTrail, 'trail', () => {
  if (!settings.trail) trailPoints.length = 0;
});
bindToggle(btnMirror, 'mirror', () => {
  stageEl.classList.toggle('mirror', settings.mirror);
});

[btnHand, btnFace, btnBody, btnObject, btnZone, btnTurbo, btnSkeleton, btnGlow, btnTrail, btnMirror].forEach((b) => {
  const k = b.id.replace('toggle-', '');
  b.classList.toggle('active', !!settings[k]);
});
