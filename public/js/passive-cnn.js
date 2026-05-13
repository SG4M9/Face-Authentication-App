/*
 * Passive CNN-based PAD via FaceRecognitionNet (ResNet-34) feature variance
 * ----------------------------------------------------------------------------
 * Phien ban truoc dung MobileNetV2 qua TF.js standalone -> xung dot kernel
 * registry voi face-api.js (bundle TF.js 1.7 ben trong). faceapi.tf cung khong
 * expose tf.loadGraphModel -> khong nap duoc external model.
 *
 * Phien ban nay: TAI SU DUNG CNN san co cua face-api.js.
 *
 * Ban chat: FaceRecognitionNet la mot ResNet-34 derivative (dlib-style) duoc
 * train tren VGGFace2 voi triplet loss -> output 128-D embedding identity-
 * invariant. Mac du designed de stable cho cung mot nguoi, embedding VAN
 * thay doi giua cac frame do:
 *   - micro head pose, tilt, distance to camera
 *   - bieu cam thoang qua (mat blink, moi nhech)
 *   - lighting drift (AGC cua camera, bong)
 *   - reflectance da (chi co o nguoi that)
 *
 * Voi anh in/man hinh tinh -> embedding GAN NHU KHONG DOI giua frame
 * -> mean pairwise cosine distance ~= 0 -> tu choi.
 *
 * Threshold thuc nghiem: live face co meanCos ~ 0.0005-0.005, static = 0.
 * Default threshold 0.0008 (chinh duoc trong admin).
 *
 * Tham chieu:
 *   - Liu et al., "Learning Deep Models for Face Anti-Spoofing" (CVPR 2018)
 *     ung dung temporal CNN features cho liveness
 *   - King, "Dlib FaceRecognitionNet" (network architecture used by face-api.js)
 */
(function () {
  console.log('[PassiveCNN] v12 loaded - hybrid: strict signals MUST pass + total >= 2/3');

  function cosineDistance(a, b) {
    let dot = 0;
    const n = a.length;
    for (let i = 0; i < n; i++) dot += a[i] * b[i];
    return 1 - dot;
  }

  function l2Normalize(arr) {
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += arr[i] * arr[i];
    const norm = Math.sqrt(sum) || 1;
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = arr[i] / norm;
    return out;
  }

  /**
   * Tinh phuong sai cua Laplacian filter tren grayscale image.
   * Chi so do do "sharpness" cua anh:
   *   - Khuon mat THAT qua webcam: 500-3000 (skin pore, hair, micro-texture)
   *   - Anh tren MAN HINH dien thoai qua webcam: 50-300 (pixel grid smooth out)
   *   - Anh IN tren giay: 20-150 (rat phang)
   *
   * Su dung 3x3 Laplacian kernel 8-tap: [[-1,-1,-1],[-1,8,-1],[-1,-1,-1]]
   * Lay variance toan anh -> robust hon mean (ne anh phang/sang dong nhat).
   *
   * Tham chieu kinh dien: Pech-Pacheco et al., "Diatom autofocusing in
   * brightfield microscopy: a comparative study" (ICPR 2000) - dung Laplacian
   * variance lam focus measure, sau nay duoc ung dung rong rai cho do sharpness
   * va lam tin hieu Face Anti-Spoofing.
   */
  function laplacianVariance(imageData) {
    const { width: w, height: h, data } = imageData;
    const gray = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      // Luma chuan ITU-R BT.601: 0.299R + 0.587G + 0.114B
      gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    }
    // Laplacian 8-tap + variance (E[X^2] - E[X]^2) trong 1 pass
    let sum = 0, sumSq = 0, count = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const lap = 8 * gray[i]
          - gray[i - 1] - gray[i + 1]
          - gray[i - w] - gray[i + w]
          - gray[i - w - 1] - gray[i - w + 1]
          - gray[i + w - 1] - gray[i + w + 1];
        sum += lap;
        sumSq += lap * lap;
        count++;
      }
    }
    const mean = sum / count;
    return sumSq / count - mean * mean;
  }

  /**
   * Tinh saturation trung binh tren face crop (HSV space).
   * - Da nguoi that: thuong 0.10 - 0.30 (skin tone mang tinh nhe)
   * - Phone screen / man hinh: thuong 0.30 - 0.55 (OLED qua sang, sRGB qua bao hoa)
   * - Anh in tren giay: thuong < 0.20 (muc in mat hon than mat)
   *
   * Khong qua cao + khong qua thap -> da that. Ngoai range -> nghi spoof.
   */
  function meanSaturation(imageData) {
    const data = imageData.data;
    let sumS = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      // S = (max-min)/max neu max>0 (HSV definition)
      sumS += max > 0 ? (max - min) / max : 0;
      count++;
    }
    return sumS / count;
  }

  class PassiveCNN {
    constructor(opts = {}) {
      this.minFrames = opts.minFrames ?? 4;
      this.maxFrames = opts.maxFrames ?? 12;
      // Nguong CNN variance (mean cosine distance giua face descriptors).
      this.cosThreshold = opts.threshold ?? 0.0008;
      // Nguong texture sharpness (Laplacian variance trung binh).
      // 80 la mac dinh cho webcam ~720p o anh sang trung binh.
      // Texture la RANGE check [min, max]:
      //   - qua thap (< min) -> nghi anh in tren giay (mat phang)
      //   - qua cao (> max) -> nghi phone screen (digital edge sac net + aliasing)
      // Real face co texture trong khoang trung gian boi optical blur cua webcam.
      // Defaults calibrate cho setup typical (webcam consumer + phone OLED).
      // Co the chinh trong admin.html cho setup khac.
      this.textureThreshold = opts.textureThreshold ?? 2600;   // min
      this.textureMax = opts.textureMax ?? 9000;               // max
      this.satMin = opts.satMin ?? 0.10;
      this.satMax = opts.satMax ?? 0.40;
      // Strict flags - signal nao strict thi BAT BUOC pass. Cac signal khong
      // strict dung majority voting tren ban than chung (>= ceil(n/2) phai pass).
      this.cnnStrict = opts.cnnStrict ?? false;
      this.textureStrict = opts.textureStrict ?? false;
      this.satStrict = opts.satStrict ?? false;
      this.intervalMs = opts.intervalMs ?? 200;

      this.featureBuf = [];     // Float32Array(128) L2-normalized
      this.textureBuf = [];     // number (Laplacian variance per frame)
      this.satBuf = [];         // number (mean HSV saturation per frame)
      this.lastInferAt = 0;
      this.lastError = null;

      // Crop canvas 128x128 - du resolution de bat micro-texture nhung
      // van nhe (vai chuc ms compute Laplacian).
      this._crop = document.createElement('canvas');
      this._crop.width = 128;
      this._crop.height = 128;
      this._cropCtx = this._crop.getContext('2d', { willReadFrequently: true });
    }

    async init() { return this; }

    /**
     * @param {Float32Array|number[]} descriptor - 128-D face embedding
     * @param {HTMLVideoElement} [video] - de extract face crop cho texture analysis
     * @param {{x,y,width,height}} [faceBox] - bounding box tu face-api
     */
    update(descriptor, video, faceBox) {
      if (!descriptor || descriptor.length === 0) return false;
      const now = performance.now();
      if (now - this.lastInferAt < this.intervalMs) return false;
      this.lastInferAt = now;

      // (1) CNN feature variance signal
      this.featureBuf.push(l2Normalize(descriptor));
      if (this.featureBuf.length > this.maxFrames) this.featureBuf.shift();

      // (2) Texture sharpness signal (Laplacian variance tren face crop)
      if (video && video.videoWidth && faceBox && faceBox.width >= 20) {
        try {
          const pad = 0.05;
          const sx = Math.max(0, faceBox.x - faceBox.width * pad);
          const sy = Math.max(0, faceBox.y - faceBox.height * pad);
          const sw = Math.min(video.videoWidth - sx, faceBox.width * (1 + 2 * pad));
          const sh = Math.min(video.videoHeight - sy, faceBox.height * (1 + 2 * pad));
          this._cropCtx.drawImage(video, sx, sy, sw, sh, 0, 0, 128, 128);
          const img = this._cropCtx.getImageData(0, 0, 128, 128);
          const lapVar = laplacianVariance(img);
          this.textureBuf.push(lapVar);
          if (this.textureBuf.length > this.maxFrames) this.textureBuf.shift();
          // (3) Color saturation (HSV) - tinh tu cung ImageData de tiet kiem
          const sat = meanSaturation(img);
          this.satBuf.push(sat);
          if (this.satBuf.length > this.maxFrames) this.satBuf.shift();
        } catch (e) {
          console.warn('[PassiveCNN] texture compute failed:', e.message);
        }
      }
      return true;
    }

    /**
     * Verdict 2/3 MAJORITY VOTING tren 3 signal:
     *   1. CNN variance >= cosThreshold  (robust voi ligting)
     *   2. Texture sharpness in [textureThreshold, textureMax]  (vua robust)
     *   3. Saturation in [satMin, satMax]  (fragile voi ligting/AGC)
     *
     * Voting cho phep 1 signal fail (vd: sat lech do ligting khac registration)
     * ma van pass neu 2 signal con lai ôn. Chong phone replay van hieu qua
     * vi phone thuong fail >= 2 trong 3 signal cung luc.
     *
     * Tham chieu: ensemble methods trong FAS literature thuong dung majority
     * vote (Boulkenafet et al., "Face Anti-Spoofing: A Survey", 2021) - giam
     * false-reject ma giu duoc TPR cho real attack.
     */
    verdict() {
      const n = this.featureBuf.length;
      if (n < this.minFrames) {
        return {
          ready: false, passed: null, frames: n,
          meanCos: 0, score: 0,
          avgTexture: 0, avgSat: 0,
          cnnPassed: null, texturePassed: null, satPassed: null
        };
      }
      // (1) CNN variance
      let sum = 0, cnt = 0;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          sum += cosineDistance(this.featureBuf[i], this.featureBuf[j]);
          cnt += 1;
        }
      }
      const meanCos = sum / cnt;
      const cnnPassed = meanCos >= this.cosThreshold;

      // (2) Texture sharpness - range check
      let texSum = 0;
      for (const t of this.textureBuf) texSum += t;
      const avgTexture = this.textureBuf.length > 0 ? texSum / this.textureBuf.length : 0;
      const texturePassed = avgTexture >= this.textureThreshold && avgTexture <= this.textureMax;

      // (3) Saturation in range
      let satSum = 0;
      for (const s of this.satBuf) satSum += s;
      const avgSat = this.satBuf.length > 0 ? satSum / this.satBuf.length : 0;
      const satPassed = avgSat >= this.satMin && avgSat <= this.satMax;

      // Hybrid verdict:
      //   1. Strict signals BAT BUOC pass (any strict fail -> reject)
      //   2. Tong so signal pass (KE CA strict) phai >= 2/3 (majority)
      // Khac voi truoc: strict signals VAN duoc dem vao vote, khong loai ra.
      const strictFails = [];
      if (this.cnnStrict && !cnnPassed) strictFails.push('cnn');
      if (this.textureStrict && !texturePassed) strictFails.push('texture');
      if (this.satStrict && !satPassed) strictFails.push('saturation');

      const totalPassed = (cnnPassed ? 1 : 0) + (texturePassed ? 1 : 0) + (satPassed ? 1 : 0);
      const needed = 2;  // majority of 3
      const voteOk = totalPassed >= needed;

      const passed = strictFails.length === 0 && voteOk;
      const votes = totalPassed;  // alias cho UI consistency

      const cnnScore = Math.min(1, meanCos / (this.cosThreshold * 3));
      const textureScore = texturePassed ? 1 : Math.min(1, avgTexture / this.textureMax);
      const satScore = satPassed ? 1 : 0;
      const score = (cnnScore + textureScore + satScore) / 3;

      return {
        ready: true, passed, frames: n, votes, needed,
        strictFails,
        strict: { cnn: this.cnnStrict, texture: this.textureStrict, sat: this.satStrict },
        meanCos, cnnPassed,
        avgTexture, texturePassed, textureMin: this.textureThreshold, textureMax: this.textureMax,
        avgSat, satPassed, satMin: this.satMin, satMax: this.satMax,
        score
      };
    }

    reset() {
      this.featureBuf = [];
      this.textureBuf = [];
      this.satBuf = [];
      this.lastInferAt = 0;
      this.lastError = null;
    }

    avgInferMs() { return 0; }
  }

  window.PassiveCNN = {
    create: (opts) => new PassiveCNN(opts),
    libsLoaded: () => true
  };
})();
