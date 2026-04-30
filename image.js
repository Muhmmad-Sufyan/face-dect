const dropZone   = document.getElementById('drop-zone');
const fileInput  = document.getElementById('file-input');
const imgEl      = document.getElementById('user-image');
const imgWrap    = document.getElementById('image-wrap');
const svgEl      = document.getElementById('image-svg');
const loaderEl   = document.getElementById('image-loader');
const loaderTxt  = document.getElementById('image-loader-text');
const stageEl    = document.getElementById('image-stage');
const dragHintEl = document.getElementById('drag-hint');

const btnHand    = document.getElementById('toggle-hand');
const btnFace    = document.getElementById('toggle-face');
const btnBody    = document.getElementById('toggle-body');
const btnObject  = document.getElementById('toggle-object');
const btnUpload  = document.getElementById('upload-btn');
const btnReset   = document.getElementById('reset-btn');
const btnDownload = document.getElementById('download-btn');

const SVG_NS = 'http://www.w3.org/2000/svg';
const settings = { hand: true, face: true, body: true, object: true };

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
const FINGER_TIPS = new Set([4, 8, 12, 16, 20]);

let currentImage = null;
const results = { hands: null, face: null, pose: null, objects: [] };
const draggables = [];

let hands, faceMesh, pose, cocoModel;
let modelsReady = false;
let initPromise = null;

const layers = {
  body:   makeLayer('body'),
  hand:   makeLayer('hand'),
  face:   makeLayer('face'),
  object: makeLayer('object'),
};

function el(tag, attrs) {
  const e = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v !== undefined && v !== null) e.setAttribute(k, v);
    }
  }
  return e;
}

function makeLayer(kind) {
  const g = el('g', { class: 'layer layer-' + kind, 'data-layer': kind });
  svgEl.appendChild(g);
  return g;
}

function showLoader(text) {
  loaderTxt.textContent = text;
  loaderEl.classList.remove('hidden');
}
function hideLoader() {
  loaderEl.classList.add('hidden');
}

function initModels() {
  if (initPromise) return initPromise;
  showLoader('Loading models…');
  initPromise = (async () => {
    hands = new Hands({
      locateFile: (f) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${f}`,
    });
    hands.setOptions({
      maxNumHands: 4,
      modelComplexity: 1,
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
      staticImageMode: true,
    });
    hands.onResults((r) => { results.hands = r; });

    faceMesh = new FaceMesh({
      locateFile: (f) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/${f}`,
    });
    faceMesh.setOptions({
      maxNumFaces: 5,
      refineLandmarks: true,
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
      staticImageMode: true,
    });
    faceMesh.onResults((r) => { results.face = r; });

    pose = new Pose({
      locateFile: (f) => `https://cdn.jsdelivr.net/npm/@mediapipe/pose@0.5.1675469404/${f}`,
    });
    pose.setOptions({
      modelComplexity: 2,
      smoothLandmarks: false,
      enableSegmentation: false,
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
      staticImageMode: true,
    });
    pose.onResults((r) => { results.pose = r; });

    cocoModel = await cocoSsd.load({ base: 'mobilenet_v2' });
    modelsReady = true;
  })();
  return initPromise;
}

initModels()
  .then(() => { if (!currentImage) hideLoader(); })
  .catch((e) => {
    console.error('Model init failed', e);
    showLoader('Failed to load models. Reload the page.');
  });

// --- File handling ---------------------------------------------------------
function pickFile() { fileInput.click(); }

dropZone.addEventListener('click', pickFile);
btnUpload.addEventListener('click', pickFile);

fileInput.addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) handleFile(file);
});

['dragenter', 'dragover'].forEach((ev) => {
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.add('dragging');
  });
  stageEl.addEventListener(ev, (e) => e.preventDefault());
});
['dragleave', 'dragend'].forEach((ev) => {
  dropZone.addEventListener(ev, () => dropZone.classList.remove('dragging'));
});
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragging');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) handleFile(file);
});
stageEl.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) handleFile(file);
});

async function handleFile(file) {
  if (!file.type.startsWith('image/')) {
    alert('Please choose an image file.');
    return;
  }

  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = async () => {
    currentImage = img;
    imgEl.src = url;
    imgWrap.classList.remove('hidden');
    dropZone.classList.add('hidden');

    const w = img.naturalWidth, h = img.naturalHeight;
    svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svgEl.setAttribute('width', w);
    svgEl.setAttribute('height', h);
    clearLayers();

    showLoader(modelsReady ? 'Analyzing…' : 'Loading models…');
    await initModels();
    showLoader('Analyzing…');

    results.hands = null;
    results.face = null;
    results.pose = null;
    results.objects = [];

    try {
      await runDetections(img);
    } catch (e) {
      console.error('Detection failed', e);
    }
    hideLoader();
    buildAll();
    btnDownload.disabled = false;
    btnReset.disabled = false;
    flashHint();
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    alert('Could not load that image.');
  };
  img.src = url;
}

async function runDetections(img) {
  const tasks = [];
  if (settings.hand)   tasks.push(hands.send({ image: img }));
  if (settings.face)   tasks.push(faceMesh.send({ image: img }));
  if (settings.body)   tasks.push(pose.send({ image: img }));
  if (settings.object) {
    tasks.push(cocoModel.detect(img, 30, 0.3).then((p) => { results.objects = p; }));
  }
  await Promise.all(tasks);
}

function flashHint() {
  if (!dragHintEl) return;
  dragHintEl.classList.add('show');
  setTimeout(() => dragHintEl.classList.remove('show'), 3500);
}

// --- SVG building ----------------------------------------------------------
function clearLayers() {
  draggables.length = 0;
  for (const k in layers) {
    const g = layers[k];
    while (g.firstChild) g.removeChild(g.firstChild);
  }
}

function scaleFor(w, h) {
  return Math.max(1, Math.min(w, h) / 600);
}

function strokedLines(pairs, landmarks, w, h, opts) {
  const group = el('g', {
    stroke: opts.stroke,
    'stroke-width': opts.strokeWidth,
    'stroke-opacity': opts.opacity != null ? opts.opacity : 1,
    fill: 'none',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  for (const pair of pairs) {
    const a = landmarks[pair[0]];
    const b = landmarks[pair[1]];
    if (!a || !b) continue;
    group.appendChild(el('line', {
      x1: a.x * w, y1: a.y * h,
      x2: b.x * w, y2: b.y * h,
    }));
  }
  return group;
}

function buildHand(landmarks, handedness, w, h) {
  const s = scaleFor(w, h);
  const colors = HAND_COLORS[handedness] || HAND_COLORS.Left;
  const g = el('g', { 'data-kind': 'hand' });

  if (window.HAND_CONNECTIONS) {
    g.appendChild(strokedLines(window.HAND_CONNECTIONS, landmarks, w, h, {
      stroke: colors.primary, strokeWidth: 7.5 * s, opacity: 0.35,
    }));
    g.appendChild(strokedLines(window.HAND_CONNECTIONS, landmarks, w, h, {
      stroke: '#ffffff', strokeWidth: 2.5 * s,
    }));
  }

  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i];
    const isTip = FINGER_TIPS.has(i);
    g.appendChild(el('circle', {
      cx: lm.x * w, cy: lm.y * h, r: (isTip ? 7 : 4) * s,
      fill: colors.secondary, stroke: colors.primary, 'stroke-width': 1.5 * s,
    }));
  }

  const palm = landmarks[9];
  if (palm) {
    const t = el('text', {
      x: palm.x * w, y: palm.y * h - 18 * s,
      fill: colors.secondary,
      'text-anchor': 'middle',
      'font-family': '"Segoe UI", system-ui, sans-serif',
      'font-weight': 700,
      'font-size': 14 * s,
    });
    t.textContent = handedness.toUpperCase();
    g.appendChild(t);
  }
  return g;
}

function buildFace(landmarks, w, h) {
  const s = scaleFor(w, h);
  const g = el('g', { 'data-kind': 'face' });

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
    g.appendChild(strokedLines(cs, landmarks, w, h, {
      stroke: FACE_COLOR.primary, strokeWidth: 4.8 * s, opacity: 0.35,
    }));
    g.appendChild(strokedLines(cs, landmarks, w, h, {
      stroke: '#ffffff', strokeWidth: 1.6 * s,
    }));
  }

  const keyIndices = [468, 473, 1, 61, 291, 199];
  for (const i of keyIndices) {
    const lm = landmarks[i];
    if (!lm) continue;
    g.appendChild(el('circle', {
      cx: lm.x * w, cy: lm.y * h, r: 4 * s,
      fill: FACE_COLOR.secondary, stroke: FACE_COLOR.primary, 'stroke-width': 1.5 * s,
    }));
  }

  if (landmarks[10]) {
    const t = el('text', {
      x: landmarks[10].x * w, y: landmarks[10].y * h - 8 * s,
      fill: FACE_COLOR.secondary,
      'text-anchor': 'middle',
      'font-family': '"Segoe UI", system-ui, sans-serif',
      'font-weight': 700,
      'font-size': 14 * s,
    });
    t.textContent = 'FACE';
    g.appendChild(t);
  }
  return g;
}

function buildPose(landmarks, w, h) {
  const s = scaleFor(w, h);
  const g = el('g', { 'data-kind': 'body' });

  if (window.POSE_CONNECTIONS) {
    g.appendChild(strokedLines(window.POSE_CONNECTIONS, landmarks, w, h, {
      stroke: BODY_COLOR.primary, strokeWidth: 9 * s, opacity: 0.35,
    }));
    g.appendChild(strokedLines(window.POSE_CONNECTIONS, landmarks, w, h, {
      stroke: '#ffffff', strokeWidth: 3 * s,
    }));
  }

  for (let i = 11; i < landmarks.length; i++) {
    const lm = landmarks[i];
    if (!lm || (lm.visibility !== undefined && lm.visibility < 0.4)) continue;
    g.appendChild(el('circle', {
      cx: lm.x * w, cy: lm.y * h, r: 6 * s,
      fill: BODY_COLOR.secondary, stroke: BODY_COLOR.primary, 'stroke-width': 1.5 * s,
    }));
  }

  const head = landmarks[0];
  if (head) {
    const t = el('text', {
      x: head.x * w, y: head.y * h - 18 * s,
      fill: BODY_COLOR.secondary,
      'text-anchor': 'middle',
      'font-family': '"Segoe UI", system-ui, sans-serif',
      'font-weight': 700,
      'font-size': 14 * s,
    });
    t.textContent = 'BODY';
    g.appendChild(t);
  }
  return g;
}

function colorForClass(cls) {
  let h = 0;
  for (let i = 0; i < cls.length; i++) h = (h * 31 + cls.charCodeAt(i)) >>> 0;
  return OBJECT_PALETTE[h % OBJECT_PALETTE.length];
}

function buildObject(p, w, h) {
  const s = scaleFor(w, h);
  const [x, y, ww, hh] = p.bbox;
  const color = colorForClass(p.class);
  const g = el('g', { 'data-kind': 'object' });

  g.appendChild(el('rect', {
    x, y, width: ww, height: hh,
    fill: 'none', stroke: color, 'stroke-width': 2.5 * s,
  }));

  const label = `${p.class} ${(p.score * 100) | 0}%`;
  const fontSize = 13 * s;
  const padX = 6 * s;
  const tagH = 20 * s;
  const textW = label.length * fontSize * 0.58;
  let tagY = y - tagH - 2;
  if (tagY < 0) tagY = y + 2;

  g.appendChild(el('rect', {
    x, y: tagY, width: textW + padX * 2, height: tagH,
    fill: color,
  }));

  const t = el('text', {
    x: x + padX, y: tagY + tagH / 2,
    fill: '#000',
    'font-family': '"Segoe UI", system-ui, sans-serif',
    'font-weight': 600,
    'font-size': fontSize,
    'dominant-baseline': 'middle',
  });
  t.textContent = label;
  g.appendChild(t);

  return g;
}

function addHitArea(group) {
  let bb;
  try { bb = group.getBBox(); } catch (e) { return; }
  if (!bb || !(bb.width > 0) || !(bb.height > 0)) return;
  const pad = 6;
  const hit = el('rect', {
    x: bb.x - pad, y: bb.y - pad,
    width: bb.width + pad * 2,
    height: bb.height + pad * 2,
    class: 'hit',
    'pointer-events': 'all',
  });
  group.insertBefore(hit, group.firstChild);
}

function placeDraggable(group, layer) {
  layer.appendChild(group);
  addHitArea(group);
  makeDraggable(group);
  draggables.push(group);
}

function buildAll() {
  if (!currentImage) return;
  const w = currentImage.naturalWidth, h = currentImage.naturalHeight;

  if (settings.body && results.pose && results.pose.poseLandmarks) {
    placeDraggable(buildPose(results.pose.poseLandmarks, w, h), layers.body);
  }
  if (settings.hand && results.hands) {
    const hs = results.hands.multiHandLandmarks || [];
    const hd = results.hands.multiHandedness || [];
    for (let i = 0; i < hs.length; i++) {
      placeDraggable(buildHand(hs[i], (hd[i] && hd[i].label) || 'Left', w, h), layers.hand);
    }
  }
  if (settings.face && results.face) {
    for (const f of results.face.multiFaceLandmarks || []) {
      placeDraggable(buildFace(f, w, h), layers.face);
    }
  }
  if (settings.object && results.objects && results.objects.length) {
    for (const p of results.objects) {
      placeDraggable(buildObject(p, w, h), layers.object);
    }
  }
}

// --- Dragging --------------------------------------------------------------
function svgPoint(clientX, clientY) {
  const ctm = svgEl.getScreenCTM();
  if (!ctm) return { x: clientX, y: clientY };
  const pt = svgEl.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  return pt.matrixTransform(ctm.inverse());
}

function makeDraggable(group) {
  group.classList.add('draggable');
  let dragging = false;
  let startX = 0, startY = 0;
  let baseX = 0, baseY = 0;
  let pid = null;

  function getTranslate() {
    return [
      parseFloat(group.dataset.tx || '0'),
      parseFloat(group.dataset.ty || '0'),
    ];
  }
  function setTranslate(x, y) {
    group.dataset.tx = x;
    group.dataset.ty = y;
    group.setAttribute('transform', `translate(${x} ${y})`);
  }

  group.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    dragging = true;
    pid = e.pointerId;
    const t = getTranslate();
    baseX = t[0]; baseY = t[1];
    const pt = svgPoint(e.clientX, e.clientY);
    startX = pt.x; startY = pt.y;
    try { group.setPointerCapture(pid); } catch (_) {}
    group.classList.add('selected');
    group.parentNode.appendChild(group);
  });
  group.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== pid) return;
    const pt = svgPoint(e.clientX, e.clientY);
    setTranslate(baseX + (pt.x - startX), baseY + (pt.y - startY));
  });
  function end() {
    if (!dragging) return;
    dragging = false;
    try { group.releasePointerCapture(pid); } catch (_) {}
    group.classList.remove('selected');
  }
  group.addEventListener('pointerup', end);
  group.addEventListener('pointercancel', end);
  group.addEventListener('lostpointercapture', end);
}

// --- Toggles ---------------------------------------------------------------
function bindToggle(btn, key) {
  btn.addEventListener('click', () => {
    settings[key] = !settings[key];
    btn.classList.toggle('active', settings[key]);
    layers[key].style.display = settings[key] ? '' : 'none';
  });
}
bindToggle(btnHand,   'hand');
bindToggle(btnFace,   'face');
bindToggle(btnBody,   'body');
bindToggle(btnObject, 'object');

// --- Reset positions -------------------------------------------------------
btnReset.addEventListener('click', () => {
  for (const g of draggables) {
    g.dataset.tx = '0';
    g.dataset.ty = '0';
    g.removeAttribute('transform');
  }
});

// --- Download composited image --------------------------------------------
btnDownload.addEventListener('click', () => {
  if (!currentImage) return;
  const w = currentImage.naturalWidth, h = currentImage.naturalHeight;
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const octx = out.getContext('2d');
  octx.drawImage(currentImage, 0, 0);

  const clone = svgEl.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', w);
  clone.setAttribute('height', h);
  for (const k in layers) {
    if (!settings[k]) {
      const cl = clone.querySelector(`g[data-layer="${k}"]`);
      if (cl) cl.setAttribute('display', 'none');
    }
  }

  const ser = new XMLSerializer().serializeToString(clone);
  const blob = new Blob([ser], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const svgImg = new Image();
  svgImg.onload = () => {
    octx.drawImage(svgImg, 0, 0, w, h);
    URL.revokeObjectURL(url);
    out.toBlob((b) => {
      if (!b) return;
      const u = URL.createObjectURL(b);
      const a = document.createElement('a');
      a.href = u;
      a.download = 'vision-ai-trace.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 1000);
    }, 'image/png');
  };
  svgImg.onerror = () => URL.revokeObjectURL(url);
  svgImg.src = url;
});
