// Tien ich dung chung cho front-end

/**
 * HTML-escape de tranh XSS khi noi du lieu nguoi dung vao innerHTML.
 * QUAN TRONG: phai goi nay cho moi gia tri user-controlled truoc khi noi.
 */
window.escapeHtml = function(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

window.toast = function(msg, type = '', ms = 3500) {
  const old = document.querySelector('.toast');
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
};

window.api = async function(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
    body: opts.body ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
};

window.MODELS_URL = '/models';

/**
 * Avatar component: chuoi -> SVG gradient + initials. Khong load anh nen
 * khong leak metadata, khong can /api/avatar endpoint.
 */
window.makeAvatar = function(name, size = 40) {
  const s = String(name || '?').trim();
  const initials = s.length === 0 ? '?'
    : s.split(/\s+/).slice(0, 2).map(p => p[0].toUpperCase()).join('');
  // Hash don gian de chon mau (deterministic theo username)
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const hue1 = h % 360;
  const hue2 = (hue1 + 60) % 360;
  const id = `g${h.toString(36)}`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" style="vertical-align:middle;border-radius:50%;">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue1},65%,55%)"/>
      <stop offset="1" stop-color="hsl(${hue2},65%,40%)"/>
    </linearGradient></defs>
    <rect width="40" height="40" fill="url(#${id})"/>
    <text x="50%" y="55%" text-anchor="middle" dominant-baseline="middle" font-family="Inter, sans-serif" font-weight="700" font-size="16" fill="#fff">${escapeHtml(initials)}</text>
  </svg>`;
};

window.loadFaceApiModels = async function(opts = {}) {
  const { withDetector = true, withLandmarks = true, withRecognition = true, withExpressions = true } = opts;
  const tasks = [];
  if (withDetector) tasks.push(faceapi.nets.tinyFaceDetector.loadFromUri(MODELS_URL));
  if (withLandmarks) tasks.push(faceapi.nets.faceLandmark68Net.loadFromUri(MODELS_URL));
  if (withRecognition) tasks.push(faceapi.nets.faceRecognitionNet.loadFromUri(MODELS_URL));
  if (withExpressions) tasks.push(faceapi.nets.faceExpressionNet.loadFromUri(MODELS_URL));
  await Promise.all(tasks);
};

window.startWebcam = async function(videoEl) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
    audio: false
  });
  videoEl.srcObject = stream;
  await new Promise(r => videoEl.onloadedmetadata = r);
  await videoEl.play();
  return stream;
};

window.stopStream = function(stream) {
  if (!stream) return;
  for (const t of stream.getTracks()) t.stop();
};
