/*
 * AES-256-GCM encrypt/decrypt cho face embedding.
 * Theo bao cao giua ky muc 7.2 (Privacy by Design): khong luu raw image,
 * chi luu embedding da ma hoa de giam thieu rui ro lo du lieu sinh trac hoc.
 */
const crypto = require('node:crypto');

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;        // GCM khuyen dung 96-bit IV
const TAG_LEN = 16;

function getMasterKey() {
  const hex = process.env.EMBEDDING_MASTER_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error('EMBEDDING_MASTER_KEY phải là chuỗi hex 64 ký tự (32 byte). Sinh bằng: openssl rand -hex 32');
  }
  return Buffer.from(hex, 'hex');
}

/**
 * Encrypt mot Float32Array (hoac mang so) thanh chuoi base64
 * Format: iv(12) || tag(16) || ciphertext
 */
function encryptEmbedding(embedding) {
  if (!Array.isArray(embedding) && !(embedding instanceof Float32Array)) {
    throw new Error('embedding phải là mảng số');
  }
  const arr = Float32Array.from(embedding);
  const plain = Buffer.from(arr.buffer);

  const key = getMasterKey();
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([iv, tag, ct]).toString('base64');
}

function decryptEmbedding(b64) {
  const buf = Buffer.from(b64, 'base64');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ct = buf.subarray(IV_LEN + TAG_LEN);

  const key = getMasterKey();
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);

  // Buffer -> Float32Array
  const f32 = new Float32Array(plain.buffer, plain.byteOffset, plain.byteLength / 4);
  return Array.from(f32);
}

module.exports = { encryptEmbedding, decryptEmbedding };
