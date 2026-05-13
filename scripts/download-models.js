/*
 * Tải các model face-api.js phiên bản 0.22.2 (khớp với CDN trong các trang HTML).
 * Models cần có:
 *   - tiny_face_detector       : phát hiện khuôn mặt nhanh
 *   - face_landmark_68         : 68 điểm mốc khuôn mặt (dùng cho EAR blink, head pose)
 *   - face_recognition         : trích xuất embedding 128 chiều (FaceNet-style)
 *   - face_expression          : phát hiện biểu cảm (dùng cho smile challenge)
 *   - ssd_mobilenetv1          : detector chính xác hơn (dự phòng)
 *
 * Script dùng streaming pipeline + verify Content-Length để tránh tải thiếu
 * khi server đóng kết nối sớm hoặc redirect.
 */

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { pipeline } = require('node:stream/promises');

const MODELS_DIR = path.join(__dirname, '..', 'public', 'models');

// Mirror chính: CDN jsdelivr trỏ vào GitHub repo theo tag 0.22.2 (cố định version,
// không bị thay đổi khi repo cập nhật master). Nếu CDN lỗi, fallback sang raw.githubusercontent.
const MIRRORS = [
  'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@0.22.2/weights',
  'https://raw.githubusercontent.com/justadudewhohacks/face-api.js/0.22.2/weights',
  'https://raw.githubusercontent.com/justadudewhohacks/face-api.js/master/weights'
];

const FILES = [
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model-shard1',
  'face_landmark_68_model-weights_manifest.json',
  'face_landmark_68_model-shard1',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model-shard1',
  'face_recognition_model-shard2',
  'face_expression_model-weights_manifest.json',
  'face_expression_model-shard1',
  'ssd_mobilenetv1_model-weights_manifest.json',
  'ssd_mobilenetv1_model-shard1',
  'ssd_mobilenetv1_model-shard2'
];

function fetch(url, maxRedirect = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        if (maxRedirect <= 0) return reject(new Error('Quá nhiều redirect'));
        res.resume();
        return fetch(res.headers.location, maxRedirect - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} cho ${url}`));
      }
      resolve(res);
    });
    req.on('error', reject);
    req.setTimeout(30_000, () => req.destroy(new Error('Timeout 30s')));
  });
}

async function downloadFile(url, dest) {
  const res = await fetch(url);
  const expected = parseInt(res.headers['content-length'] || '0', 10);

  const tmp = dest + '.part';
  await pipeline(res, fs.createWriteStream(tmp));

  const got = fs.statSync(tmp).size;
  if (expected > 0 && got !== expected) {
    fs.unlinkSync(tmp);
    throw new Error(`Tải thiếu (got=${got}, expected=${expected})`);
  }
  fs.renameSync(tmp, dest);
  return got;
}

async function downloadWithFallback(name) {
  let lastErr;
  for (const base of MIRRORS) {
    const url = `${base}/${name}`;
    const dest = path.join(MODELS_DIR, name);
    try {
      const size = await downloadFile(url, dest);
      return { ok: true, size, mirror: base };
    } catch (e) {
      lastErr = e;
      console.warn(`  [warn] ${base} -> ${e.message}`);
    }
  }
  throw lastErr || new Error('Không có mirror nào hoạt động');
}

function isComplete(filePath) {
  return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
}

async function main() {
  if (!fs.existsSync(MODELS_DIR)) fs.mkdirSync(MODELS_DIR, { recursive: true });
  console.log(`[i] Thư mục models: ${MODELS_DIR}`);

  let okCount = 0, failCount = 0;
  for (const f of FILES) {
    const dest = path.join(MODELS_DIR, f);
    if (isComplete(dest)) {
      console.log(`[skip] ${f} (đã có)`);
      okCount++;
      continue;
    }
    process.stdout.write(`[..] ${f} `);
    try {
      const { size } = await downloadWithFallback(f);
      console.log(`-> ok (${size.toLocaleString()} byte)`);
      okCount++;
    } catch (e) {
      console.log(`-> LỖI: ${e.message}`);
      failCount++;
    }
  }
  console.log(`[done] Hoàn tất: ${okCount} ok, ${failCount} lỗi.`);
  if (failCount > 0) {
    console.log('       Vui lòng kiểm tra mạng và chạy lại lệnh để tải tiếp.');
    process.exitCode = 1;
  }
}

main();
