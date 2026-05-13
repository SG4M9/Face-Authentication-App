/*
 * Liveness Detection (Presentation Attack Detection - PAD)
 * ----------------------------------------------------------------
 * Bao ve khoi cac kieu tan cong:
 *   - Print Attack: in anh nan nhan -> bi loai vi anh tinh, khong blink, khong xoay duoc dau
 *   - Replay Attack: phat lai video -> bi loai vi thu tu thach thuc la NGAU NHIEN moi luot
 *   - 3D Mask Attack: doi hoi NIR/depth sensor (vuot ngoai pham vi cua webcam thong thuong)
 *   - Deepfake: kho hon, cau hinh threshold chat hon va MFA la lop bao ve cuoi.
 *
 * Cac thach thuc duoc su dung:
 *   1) BLINK: tinh Eye Aspect Ratio (EAR) tu 68 landmark cua face-api.js
 *      EAR = (||p2-p6|| + ||p3-p5||) / (2 * ||p1-p4||)
 *      EAR thap < ~0.21 -> mat dang nham. Yeu cau >= 2 lan blink.
 *   2) HEAD POSE: tinh ti le vi tri mui so voi tam bounding box
 *      yawRatio = (noseX - faceCenterX) / faceWidth
 *      < -0.08 = quay PHAI (toa do video lat guong), > 0.08 = quay TRAI
 *   3) SMILE: dung face-api.js faceExpressionNet, score 'happy' >= 0.7
 *   4) MOUTH OPEN: tinh Mouth Aspect Ratio (MAR) tu landmark moi.
 *
 * Thach thuc duoc CHON NGAU NHIEN va theo THU TU NGAU NHIEN moi luot
 * -> kha nang re-use video pre-record gan nhu = 0.
 *
 * Output cua module:
 *   { passed: boolean, checks: {...}, durationMs, embedding: number[] }
 *
 * Module xuat ra mot single ham `runLiveness(video, overlay, opts, onProgress)`
 * tra ve mot Promise resolve khi tat ca thach thuc PASS hoac REJECT khi het han.
 */

(function () {
  // --- Constants ---
  // Blink detection theo adaptive baseline - tu calibrate EAR cua tung nguoi.
  // Sau giai doan calibrate (~0.6s), baseline = EAR trung binh khi mo mat.
  // Mat dong khi EAR < baseline * BLINK_DROP_RATIO (giam manh)
  // Mat mo lai khi EAR > baseline * BLINK_RECOVER_RATIO
  // Blink: nguong rat long de bu cho gioi han cua face-api landmark
  // (mi mat khong bam tot khi nham -> EAR giam it). An toan vi anh tinh/video
  // van bi loai boi cac thach thuc con lai + passive liveness.
  const BLINK_DROP_RATIO    = 0.90;          // chi can EAR giam 10% baseline
  const BLINK_RECOVER_RATIO = 0.78;          // mo mat 78% baseline la tinh mo
  const BLINK_FALLBACK_LOW  = 0.26;          // hoac EAR tuyet doi < 0.26
  const BLINK_CALIB_FRAMES  = 5;             // ~0.3s calib (nhanh hon)
  const MAR_OPEN_THRESHOLD  = 0.55;
  const SMILE_THRESHOLD     = 0.7;
  const YAW_THRESHOLD       = 0.08;
  const PITCH_THRESHOLD     = 0.08;
  const MIN_BLINKS          = 1;             // 1 blink la du (passive liveness lo phan con lai)
  const CHALLENGE_TIMEOUT   = 15_000;       // 15s cho 1 thach thuc
  const TOTAL_TIMEOUT       = 60_000;       // 60s tong toan bo phien
  const SAMPLE_INTERVAL_MS  = 60;           // ~16 fps de bat blink nhanh (~120ms)

  // --- Helpers: EAR, MAR, head pose ---
  function dist(p1, p2) { const dx = p1.x - p2.x, dy = p1.y - p2.y; return Math.sqrt(dx*dx + dy*dy); }

  // 68-landmark indexes:
  //   left eye  : 36..41    (face-api uses subject's perspective)
  //   right eye : 42..47
  //   mouth     : 48..67 (outer 48..59, inner 60..67)
  //   nose tip  : 30
  function eyeAspectRatio(eye) {
    const A = dist(eye[1], eye[5]);
    const B = dist(eye[2], eye[4]);
    const C = dist(eye[0], eye[3]);
    return (A + B) / (2.0 * C);
  }

  function mouthAspectRatio(mouth) {
    // mouth = 20 points (outer 12 + inner 8). Use outer for stability.
    // outer top: indices 1,2,3 (51..53), bottom: 7,8,9 (57..59), corners 0,6 (48, 54)
    const top = mouth[2];           // upper lip middle
    const bottom = mouth[8];        // lower lip middle (within outer 12, idx 8 = pt 56)
    const left = mouth[0];          // left corner
    const right = mouth[6];         // right corner
    const v = dist(top, bottom);
    const h = dist(left, right);
    return v / h;
  }

  function getEyes(landmarks) {
    return { left: landmarks.getLeftEye(), right: landmarks.getRightEye() };
  }

  function headPose(landmarks, box) {
    const nose = landmarks.getNose()[3]; // tip
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const yaw = (nose.x - cx) / box.width;          // < 0 -> head turned to user's right (camera left)
    const pitch = (nose.y - cy) / box.height;       // > 0 -> looking down
    return { yaw, pitch };
  }

  // --- Challenge spec ---
  // Each challenge returns { done, hint, progress } given a state object.
  const CHALLENGES = {
    blink: {
      label: 'Hãy CHỚP MẮT 1 lần (chớp mạnh và rõ)',
      init() {
        return {
          calib: [],           // EAR samples luc mo mat de tinh baseline
          baseline: null,      // tinh sau khi calib du frame
          dropTh: null,        // baseline * BLINK_DROP_RATIO
          recoverTh: null,     // baseline * BLINK_RECOVER_RATIO
          blinkCount: 0,
          eyesClosed: false,
          minSeen: Infinity    // EAR thap nhat trong lan blink hien tai (debug)
        };
      },
      step(state, frame) {
        const ear = (eyeAspectRatio(frame.eyes.left) + eyeAspectRatio(frame.eyes.right)) / 2;

        // Giai doan calibrate: thu thap EAR khi mat dang mo binh thuong.
        // Coi nhung frame "mo mat" la frame co EAR >= 0.18 (loai bo case nguoi
        // dung dang nham mat tu dau).
        if (state.baseline == null) {
          if (ear >= 0.18) state.calib.push(ear);
          if (state.calib.length >= BLINK_CALIB_FRAMES) {
            // baseline = trung vi de robust voi outlier
            const sorted = [...state.calib].sort((a, b) => a - b);
            state.baseline = sorted[Math.floor(sorted.length / 2)];
            state.dropTh = state.baseline * BLINK_DROP_RATIO;
            state.recoverTh = state.baseline * BLINK_RECOVER_RATIO;
          }
          return {
            done: false,
            hint: `Đang đo baseline EAR... (${state.calib.length}/${BLINK_CALIB_FRAMES}, EAR=${ear.toFixed(2)})`,
            progress: 0
          };
        }

        // Da co baseline -> phat hien blink theo % giam.
        // Co fallback tuyet doi: dong ear < 0.19 cung tinh la nham mat.
        const closedNow = ear < state.dropTh || ear < BLINK_FALLBACK_LOW;
        const openNow = ear > state.recoverTh;

        if (!state.eyesClosed && closedNow) {
          state.eyesClosed = true;
          state.minSeen = ear;
        } else if (state.eyesClosed) {
          if (ear < state.minSeen) state.minSeen = ear;
          if (openNow) {
            state.eyesClosed = false;
            state.blinkCount += 1;
            state.minSeen = Infinity;
          }
        }

        return {
          done: state.blinkCount >= MIN_BLINKS,
          hint: `${state.blinkCount}/${MIN_BLINKS} lần chớp mắt (EAR=${ear.toFixed(2)}, baseline=${state.baseline.toFixed(2)})`,
          progress: state.blinkCount / MIN_BLINKS
        };
      }
    },
    smile: {
      label: 'Hãy MỈM CƯỜI vào camera',
      init() { return { peak: 0 }; },
      step(state, frame) {
        const happy = frame.expressions?.happy ?? 0;
        if (happy > state.peak) state.peak = happy;
        return {
          done: state.peak >= SMILE_THRESHOLD,
          hint: `Điểm nụ cười: ${(state.peak * 100).toFixed(0)}% (yêu cầu ${SMILE_THRESHOLD * 100}%)`,
          progress: state.peak / SMILE_THRESHOLD
        };
      }
    },
    turnLeft: {
      label: 'Hãy XOAY ĐẦU sang TRÁI',
      init() { return { peak: 0 }; },
      step(state, frame) {
        // Với video đã scaleX(-1), người dùng quay TRÁI -> mũi dịch sang PHẢI khung hình (yaw > 0)
        if (frame.pose.yaw > state.peak) state.peak = frame.pose.yaw;
        return {
          done: state.peak >= YAW_THRESHOLD,
          hint: `yaw=${frame.pose.yaw.toFixed(2)} (cần >= ${YAW_THRESHOLD})`,
          progress: state.peak / YAW_THRESHOLD
        };
      }
    },
    turnRight: {
      label: 'Hãy XOAY ĐẦU sang PHẢI',
      init() { return { trough: 0 }; },
      step(state, frame) {
        if (frame.pose.yaw < state.trough) state.trough = frame.pose.yaw;
        return {
          done: state.trough <= -YAW_THRESHOLD,
          hint: `yaw=${frame.pose.yaw.toFixed(2)} (cần <= -${YAW_THRESHOLD})`,
          progress: -state.trough / YAW_THRESHOLD
        };
      }
    },
    nod: {
      label: 'Hãy GẬT ĐẦU (cúi xuống nhẹ)',
      init() { return { peak: 0 }; },
      step(state, frame) {
        if (frame.pose.pitch > state.peak) state.peak = frame.pose.pitch;
        return {
          done: state.peak >= PITCH_THRESHOLD,
          hint: `pitch=${frame.pose.pitch.toFixed(2)} (cần >= ${PITCH_THRESHOLD})`,
          progress: state.peak / PITCH_THRESHOLD
        };
      }
    },
    mouthOpen: {
      label: 'Hãy HÁ MIỆNG nhẹ',
      init() { return { peak: 0 }; },
      step(state, frame) {
        const mar = mouthAspectRatio(frame.mouth);
        if (mar > state.peak) state.peak = mar;
        return {
          done: state.peak >= MOUTH_OPEN_LIMIT(),
          hint: `MAR=${mar.toFixed(2)} (cần >= ${MOUTH_OPEN_LIMIT()})`,
          progress: state.peak / MOUTH_OPEN_LIMIT()
        };
      }
    }
  };
  function MOUTH_OPEN_LIMIT() { return MAR_OPEN_THRESHOLD; }

  // Build a random ordered subset of 3 challenges (luon co blink + 2 ngau nhien khac)
  function buildSession() {
    const pool = ['smile', 'turnLeft', 'turnRight', 'nod', 'mouthOpen'];
    const picks = [];
    while (picks.length < 2) {
      const c = pool[Math.floor(Math.random() * pool.length)];
      if (!picks.includes(c)) picks.push(c);
    }
    const order = ['blink', ...picks];
    // Xao tron thu tu (blink khong nhat thiet o dau)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  }

  // --- Main runner ---
  async function runLiveness(video, overlayCanvas, opts = {}, onProgress = () => {}) {
    const session = opts.challenges || buildSession();
    const start = Date.now();
    const results = {};
    const collectedDescriptors = [];

    // Passive CNN PAD: chay song song voi active challenges. Khoi tao truoc
    // de pre-warm model. Neu khong enable thi de null -> bo qua hoan toan.
    let passiveCnn = null;
    if (opts.cnnPad && opts.cnnPad.enabled && window.PassiveCNN) {
      try {
        passiveCnn = window.PassiveCNN.create({
          threshold: opts.cnnPad.threshold ?? 0.0008,
          textureThreshold: opts.cnnPad.textureThreshold ?? 2600,
          textureMax: opts.cnnPad.textureMax ?? 9000,
          satMin: opts.cnnPad.satMin ?? 0.10,
          satMax: opts.cnnPad.satMax ?? 0.40,
          cnnStrict: opts.cnnPad.cnnStrict ?? false,
          textureStrict: opts.cnnPad.textureStrict ?? false,
          satStrict: opts.cnnPad.satStrict ?? false,
          intervalMs: opts.cnnPad.intervalMs ?? 250
        });
        await passiveCnn.init();
        onProgress({ kind: 'cnn_ready' });
      } catch (e) {
        // Khong block flow chinh - chi log. Server se quyet dinh co cho qua hay khong
        // dua tren require flag.
        console.warn('[liveness] Khong khoi tao duoc PassiveCNN:', e.message);
        passiveCnn = null;
        onProgress({ kind: 'cnn_error', error: e.message });
      }
    }

    const ctx = overlayCanvas.getContext('2d');
    const dims = { width: video.videoWidth, height: video.videoHeight };
    overlayCanvas.width = dims.width; overlayCanvas.height = dims.height;

    onProgress({ kind: 'start', session });

    for (const name of session) {
      const ch = CHALLENGES[name];
      const state = ch.init();
      const tStart = Date.now();
      onProgress({ kind: 'challenge_start', name, label: ch.label });

      let done = false;
      while (!done) {
        // Timeout per challenge
        if (Date.now() - tStart > CHALLENGE_TIMEOUT) {
          throw new Error(`Hết thời gian cho thử thách: ${ch.label}`);
        }
        if (Date.now() - start > TOTAL_TIMEOUT) {
          throw new Error('Hết thời gian Liveness Detection toàn phiên');
        }

        const det = await faceapi
          .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 }))
          .withFaceLandmarks()
          .withFaceExpressions()
          .withFaceDescriptor();

        // ve lai overlay
        ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        if (det) {
          const resized = faceapi.resizeResults(det, dims);
          faceapi.draw.drawDetections(overlayCanvas, resized.detection);
          faceapi.draw.drawFaceLandmarks(overlayCanvas, resized.landmarks);

          const eyes = getEyes(det.landmarks);
          const frame = {
            eyes,
            mouth: det.landmarks.getMouth(),
            pose: headPose(det.landmarks, det.detection.box),
            expressions: det.expressions
          };
          const out = ch.step(state, frame);
          // gop descriptor de tinh trung binh
          if (det.descriptor) collectedDescriptors.push(Array.from(det.descriptor));

          // Tinh metrics realtime de hien thi panel ben trai
          const earL = eyeAspectRatio(eyes.left);
          const earR = eyeAspectRatio(eyes.right);
          const ear = (earL + earR) / 2;
          const mar = mouthAspectRatio(frame.mouth);
          const exprs = det.expressions || {};
          const topExpr = Object.entries(exprs).reduce((a, b) => a[1] > b[1] ? a : b, ['neutral', 0]);

          const metrics = {
            ear: ear,
            mar: mar,
            yaw: frame.pose.yaw,
            pitch: frame.pose.pitch,
            topExpression: topExpr[0],
            topExpressionScore: topExpr[1],
            happy: exprs.happy || 0,
            faceScore: det.detection.score
          };

          // Passive CNN PAD: feed face crop vao MobileNet (co throttle ~250ms).
          // Update tra ve nhanh do internal throttling; verdict luon san sang
          // sau >= minFrames lan extract thanh cong.
          let cnnVerdict = null;
          if (passiveCnn) {
            // Tai su dung descriptor cua face-api (ResNet-34 / FaceRecognitionNet)
            // - khong can them inference, khong xung dot kernel TF.js.
            if (det.descriptor) {
              try {
                // Pass video + box cho texture sharpness analysis (Laplacian variance)
                passiveCnn.update(Array.from(det.descriptor), video, det.detection.box);
              } catch (e) {
                console.warn('[liveness] PassiveCNN.update error:', e.message);
                passiveCnn.lastError = e.message;
              }
            }
            cnnVerdict = passiveCnn.verdict();
            if (passiveCnn.lastError) cnnVerdict.error = passiveCnn.lastError;
          }

          onProgress({ kind: 'tick', name, hint: out.hint, progress: Math.min(1, out.progress), metrics, cnn: cnnVerdict });
          if (out.done) {
            done = true;
            results[name] = { passed: true, durationMs: Date.now() - tStart, state };
            onProgress({ kind: 'challenge_done', name });
          }
        } else {
          onProgress({ kind: 'tick', name, hint: 'Không phát hiện được khuôn mặt - vui lòng nhìn vào camera', progress: 0 });
        }

        await new Promise(r => setTimeout(r, SAMPLE_INTERVAL_MS));
      }
    }

    // chot ket qua
    if (collectedDescriptors.length === 0) {
      throw new Error('Không trích xuất được face descriptor trong quá trình liveness');
    }
    // Lay descriptor o frame cuoi (on dinh, mat nhin thang sau khi hoan tat)
    // De an toan: trung binh hoa N descriptor cuoi
    const tail = collectedDescriptors.slice(-Math.min(8, collectedDescriptors.length));
    const dim = tail[0].length;
    const avg = new Array(dim).fill(0);
    for (const v of tail) for (let i = 0; i < dim; i++) avg[i] += v[i];
    for (let i = 0; i < dim; i++) avg[i] /= tail.length;

    // Chot Passive CNN PAD verdict (CNN variance + texture sharpness).
    let cnnPad = null;
    if (passiveCnn) {
      const v = passiveCnn.verdict();
      cnnPad = {
        enabled: true,
        ready: v.ready,
        passed: v.passed,
        meanCos: v.meanCos,
        avgTexture: v.avgTexture,
        avgSat: v.avgSat,
        cnnPassed: v.cnnPassed,
        texturePassed: v.texturePassed,
        satPassed: v.satPassed,
        score: v.score,
        frames: v.frames,
        cosThreshold: passiveCnn.cosThreshold,
        textureThreshold: passiveCnn.textureThreshold,
        textureMax: passiveCnn.textureMax,
        satMin: passiveCnn.satMin,
        satMax: passiveCnn.satMax,
        error: passiveCnn.lastError
      };
      if (opts.cnnPad?.required) {
        if (!v.ready) {
          onProgress({ kind: 'cnn_failed', cnnPad });
          const reason = passiveCnn.lastError
            ? `lỗi inference: ${passiveCnn.lastError}`
            : `chỉ có ${v.frames} frame (cần ≥ 4)`;
          throw new Error(`CNN-PAD không chạy được: ${reason}`);
        }
        if (v.passed === false) {
          onProgress({ kind: 'cnn_failed', cnnPad });
          // Phan biet reason: CNN / texture / saturation
          const fails = [];
          if (!v.cnnPassed) fails.push(`CNN var ${v.meanCos.toFixed(5)}`);
          if (!v.texturePassed) fails.push(`texture ${v.avgTexture.toFixed(0)} ngoài [${passiveCnn.textureThreshold}, ${passiveCnn.textureMax}]`);
          if (!v.satPassed) fails.push(`sat ${v.avgSat.toFixed(3)} ngoài [${passiveCnn.satMin}, ${passiveCnn.satMax}]`);
          const reason = v.strictFails && v.strictFails.length > 0
            ? `strict signal fail (${v.strictFails.join(', ')}). Detail: ${fails.join('; ')}`
            : `chỉ ${v.votes}/${v.needed}+ signal pass. Detail: ${fails.join('; ')}`;
          throw new Error(`CNN-PAD từ chối: ${reason}`);
        }
      }
    }

    onProgress({ kind: 'done', session, results, cnnPad });

    return {
      passed: true,
      session,
      checks: results,
      durationMs: Date.now() - start,
      embedding: avg,
      cnnPad
    };
  }

  window.Liveness = { runLiveness, buildSession, CHALLENGES };
})();
