/*
 * Face matching: tinh khoang cach Euclidean giua hai embedding 128 chieu
 * (face-api.js FaceNet). face-api.js mac dinh dung Euclidean - day la chuan
 * cua FaceNet (Schroff et al., 2015).
 *
 * Nguong tu 0.4 (strict) den 0.6 (lenient). Mac dinh 0.45.
 */

function euclideanDistance(a, b) {
  if (!a || !b || a.length !== b.length) {
    throw new Error('Embedding không hợp lệ hoặc kích thước không khớp');
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

function cosineSimilarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * @returns {{match: boolean, distance: number, similarity: number, threshold: number, confidence: number}}
 */
function compareFaces(stored, candidate, threshold) {
  const t = threshold ?? parseFloat(process.env.FACE_MATCH_THRESHOLD || '0.45');
  const distance = euclideanDistance(stored, candidate);
  const similarity = cosineSimilarity(stored, candidate);
  const match = distance <= t;
  // confidence dua tren khoang cach: 0 = match hoan hao, t = bien gioi
  const confidence = Math.max(0, Math.min(1, 1 - distance / t));
  return { match, distance, similarity, threshold: t, confidence };
}

module.exports = { euclideanDistance, cosineSimilarity, compareFaces };
