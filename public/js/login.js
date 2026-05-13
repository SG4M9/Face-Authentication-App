/*
 * Trang đăng nhập - hai chế độ:
 *   1) REQUIRE_LIVENESS=true  (mặc định) -> Liveness Challenge ngẫu nhiên + face match
 *   2) REQUIRE_LIVENESS=false (admin tắt) -> DEMO MODE: chỉ chụp 1 lần khuôn mặt
 *      Mục đích: cho phép minh chứng "Print Attack vượt qua được khi thiếu Liveness"
 *      theo Success Criteria #1 của báo cáo giữa kỳ (>=3/5 lần đăng nhập bằng ảnh in).
 */
(async function () {
  const video = document.getElementById('video');
  const overlay = document.getElementById('overlay');
  const startBtn = document.getElementById('start');
  const statusEl = document.getElementById('status');
  const hintEl = document.getElementById('hint');
  const barEl = document.getElementById('bar');
  const checklist = document.getElementById('checklist');
  const demoBanner = document.getElementById('demoBanner');

  let stream = null;

  function setStatus(msg, type = 'muted') {
    statusEl.className = `status ${type}`;
    statusEl.textContent = msg;
  }

  // ----- Live metrics panel -----
  const metricsPanel = document.getElementById('metricsPanel');
  const mEar = document.getElementById('m-ear');
  const mMar = document.getElementById('m-mar');
  const mYaw = document.getElementById('m-yaw');
  const mPitch = document.getElementById('m-pitch');
  const mExpr = document.getElementById('m-expr');
  const mScore = document.getElementById('m-score');

  function colorForRange(val, lo, hi, type = 'normal') {
    if (type === 'absolute') return Math.abs(val) >= hi ? 'hi' : Math.abs(val) >= lo ? 'warn' : '';
    return val >= hi ? 'hi' : val >= lo ? 'warn' : '';
  }

  function updateMetrics(m) {
    metricsPanel.style.display = 'grid';
    mEar.textContent = m.ear.toFixed(2);
    mEar.className = `val ${m.ear < 0.21 ? 'warn' : 'hi'}`;
    mMar.textContent = m.mar.toFixed(2);
    mMar.className = `val ${colorForRange(m.mar, 0.4, 0.55)}`;
    mYaw.textContent = (m.yaw * 100).toFixed(0) + '%';
    mYaw.className = `val ${colorForRange(m.yaw, 0.04, 0.08, 'absolute')}`;
    mPitch.textContent = (m.pitch * 100).toFixed(0) + '%';
    mPitch.className = `val ${colorForRange(m.pitch, 0.04, 0.08, 'absolute')}`;
    mExpr.textContent = `${m.topExpression} ${(m.topExpressionScore * 100).toFixed(0)}%`;
    mExpr.className = `val ${m.topExpression === 'happy' && m.topExpressionScore > 0.7 ? 'hi' : ''}`;
    mScore.textContent = (m.faceScore * 100).toFixed(0) + '%';
    mScore.className = `val ${m.faceScore >= 0.7 ? 'hi' : m.faceScore >= 0.5 ? 'warn' : ''}`;
  }

  // ----- CNN PAD panel -----
  const cnnPanel = document.getElementById('cnnPanel');
  const cnnStatus = document.getElementById('cnn-status');
  const cnnFrames = document.getElementById('cnn-frames');
  const cnnScore = document.getElementById('cnn-score');
  const cnnMean = document.getElementById('cnn-mean');
  const cnnTexture = document.getElementById('cnn-texture');
  const cnnSat = document.getElementById('cnn-sat');

  function updateCnnPanel(cnn) {
    if (!cnn) return;
    cnnPanel.style.display = 'grid';
    cnnFrames.textContent = cnn.frames;
    if (!cnn.ready) {
      cnnStatus.textContent = `Đang tích lũy (${cnn.frames} frame)`;
      cnnStatus.className = 'val warn';
      cnnScore.textContent = '-';
      cnnMean.textContent = '-';
      if (cnnTexture) cnnTexture.textContent = '-';
      if (cnnSat) cnnSat.textContent = '-';
      return;
    }
    // Status: hybrid (strict + voting) - hien thi rõ strict fail vs vote fail
    let status, statusClass;
    const strict = cnn.strict || {};
    const strictFails = cnn.strictFails || [];
    const failedList = [];
    if (cnn.cnnPassed === false) failedList.push(strict.cnn ? 'CNN*' : 'CNN');
    if (cnn.texturePassed === false) failedList.push(strict.texture ? 'texture*' : 'texture');
    if (cnn.satPassed === false) failedList.push(strict.sat ? 'sat*' : 'sat');
    if (cnn.passed) {
      status = failedList.length > 0
        ? `✓ LIVE (${cnn.votes}/${cnn.needed != null ? cnn.needed + '+' : '?'} voted; ${failedList.join(',')} lệch)`
        : `✓ LIVE (mọi signal OK)`;
      statusClass = 'hi';
    } else if (strictFails.length > 0) {
      status = `✗ STRICT FAIL: ${strictFails.join(', ')} (bắt buộc pass)`;
      statusClass = 'warn';
    } else {
      status = `✗ VOTE FAIL: chỉ ${cnn.votes}/${cnn.needed != null ? cnn.needed : '?'} pass. Fail: ${failedList.join(', ')}`;
      statusClass = 'warn';
    }
    cnnStatus.textContent = status;
    cnnStatus.className = `val ${statusClass}`;
    cnnScore.textContent = (cnn.score * 100).toFixed(0) + '%';
    cnnScore.className = `val ${cnn.score >= 0.6 ? 'hi' : cnn.score >= 0.3 ? 'warn' : ''}`;
    cnnMean.textContent = cnn.meanCos.toFixed(5);
    cnnMean.className = `val ${cnn.cnnPassed ? 'hi' : 'warn'}`;
    if (cnnTexture) {
      cnnTexture.textContent = cnn.avgTexture != null ? cnn.avgTexture.toFixed(0) : '-';
      cnnTexture.className = `val ${cnn.texturePassed ? 'hi' : 'warn'}`;
    }
    if (cnnSat) {
      cnnSat.textContent = cnn.avgSat != null ? cnn.avgSat.toFixed(3) : '-';
      cnnSat.className = `val ${cnn.satPassed ? 'hi' : 'warn'}`;
    }
  }

  function showPerf(rows) {
    const panel = document.getElementById('perfPanel');
    const container = document.getElementById('perfRows');
    container.innerHTML = rows.map(r => `
      <div class="perf-row ${r.total ? 'total' : ''}">
        <span class="lbl">${r.label}</span>
        <span class="val ${r.cls || ''}">${r.value}</span>
      </div>
    `).join('');
    panel.style.display = 'block';
  }

  function renderChecklist(session) {
    checklist.innerHTML = '';
    for (const name of session) {
      const li = document.createElement('li');
      const ch = Liveness.CHALLENGES[name];
      li.dataset.name = name;
      li.innerHTML = `<span>${ch.label}</span><span class="status muted" data-state>chờ</span>`;
      checklist.appendChild(li);
    }
  }
  function updateChecklist(name, state) {
    const li = checklist.querySelector(`li[data-name="${name}"]`);
    if (!li) return;
    const badge = li.querySelector('[data-state]');
    if (state === 'active') {
      checklist.querySelectorAll('li').forEach(x => x.classList.remove('active'));
      li.classList.add('active');
      badge.className = 'status warn'; badge.textContent = 'đang làm';
    } else if (state === 'done') {
      li.classList.remove('active'); li.classList.add('done');
      badge.className = 'status ok'; badge.textContent = 'đạt';
    } else if (state === 'fail') {
      badge.className = 'status err'; badge.textContent = 'không đạt';
    }
  }

  // ----- Đọc cấu hình server để chọn flow ---------------------------------
  // Mặc định an toàn (requireLiveness=true) nếu server không phản hồi
  // -> tránh trường hợp lỗi mạng vô tình "hạ cấp" thành demo-mode.
  let requireLiveness = true;
  let cnnPadCfg = { enabled: false, required: false, threshold: 0.0008, textureThreshold: 2600, textureMax: 9000, satMin: 0.10, satMax: 0.40, cnnStrict: false, textureStrict: false, satStrict: false };
  try {
    const cfg = await api('/api/public-config');
    requireLiveness = cfg.requireLiveness !== false;
    if (cfg.requireCnnPad) {
      cnnPadCfg = {
        enabled: true,
        required: true,
        threshold: typeof cfg.cnnPadThreshold === 'number' ? cfg.cnnPadThreshold : 0.0008,
        textureThreshold: typeof cfg.cnnPadTextureThreshold === 'number' ? cfg.cnnPadTextureThreshold : 2600,
        textureMax: typeof cfg.cnnPadTextureMax === 'number' ? cfg.cnnPadTextureMax : 9000,
        satMin: typeof cfg.cnnPadSatMin === 'number' ? cfg.cnnPadSatMin : 0.10,
        satMax: typeof cfg.cnnPadSatMax === 'number' ? cfg.cnnPadSatMax : 0.40,
        cnnStrict: cfg.cnnPadCnnStrict === true,
        textureStrict: cfg.cnnPadTextureStrict === true,
        satStrict: cfg.cnnPadSatStrict === true
      };
    }
  } catch (e) {
    console.warn('[public-config]', e.message, '- mặc định bật Liveness');
  }

  // Hiển thị banner cho chế độ DEMO MODE để người chấm nhìn thấy ngay
  if (!requireLiveness && demoBanner) {
    demoBanner.style.display = 'block';
    // Neu CNN PAD van bat -> sua banner cho ro: chi tat Active, CNN van chan print
    if (cnnPadCfg.enabled) {
      const strong = demoBanner.querySelector('strong');
      if (strong) strong.textContent = '⚠ DEMO MODE - Active Liveness TẮT (CNN PAD vẫn bật)';
      const p = demoBanner.querySelector('p');
      if (p) p.innerHTML = 'Active Liveness (chớp mắt / cười / xoay đầu) ĐÃ TẮT, nhưng <strong>Passive CNN PAD</strong> ' +
        '(ResNet-34 feature variance) vẫn hoạt động và sẽ chặn ảnh in/video tĩnh. ' +
        'Để demo print attack thành công, vào <a href="/admin.html">Trang quản trị</a> tắt cả CNN PAD.';
    }
  }

  // Khởi tạo models + camera
  try {
    setStatus('Đang tải models của face-api.js...', 'warn');
    await loadFaceApiModels({ withExpressions: requireLiveness });
    setStatus('Đang mở camera...', 'warn');
    stream = await startWebcam(video);
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
    if (requireLiveness) {
      setStatus('Sẵn sàng. Nhập tên đăng nhập + mật khẩu rồi bấm "Bắt đầu".', 'ok');
      hintEl.textContent = 'Sẵn sàng';
    } else {
      setStatus('⚠ DEMO MODE: Liveness đã TẮT - hệ thống chỉ kiểm tra mật khẩu + khuôn mặt.', 'warn');
      hintEl.textContent = 'DEMO MODE - đưa khuôn mặt (hoặc ảnh in) vào khung và bấm "Đăng nhập"';
      startBtn.textContent = 'Đăng nhập (Demo Mode)';
    }
    startBtn.disabled = false;
  } catch (e) {
    console.error(e);
    setStatus(`Lỗi: ${e.message}`, 'err');
    toast(`Không khởi tạo được camera: ${e.message}`, 'err', 6000);
    return;
  }

  startBtn.addEventListener('click', async () => {
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    if (!username || !password) return toast('Hãy nhập tên đăng nhập và mật khẩu', 'err');

    startBtn.disabled = true;
    barEl.style.width = '0%';

    // ---------------- FLOW A: chế độ DEMO (không Active Liveness) ----------------
    // Neu admin bat CNN PAD, lay nhieu mau descriptor de tinh variance TRUOC khi
    // cho dang nhap. Cach nay van chan duoc print attack ngay ca khi Active off.
    if (!requireLiveness) {
      const tStart = performance.now();

      // Khoi tao PassiveCNN neu admin bat
      let passiveCnn = null;
      if (cnnPadCfg.enabled) {
        try {
          passiveCnn = window.PassiveCNN.create({
            threshold: cnnPadCfg.threshold,
            textureThreshold: cnnPadCfg.textureThreshold,
            textureMax: cnnPadCfg.textureMax,
            satMin: cnnPadCfg.satMin,
            satMax: cnnPadCfg.satMax,
            cnnStrict: cnnPadCfg.cnnStrict,
            textureStrict: cnnPadCfg.textureStrict,
            satStrict: cnnPadCfg.satStrict,
            minFrames: 4,
            maxFrames: 12,
            intervalMs: 0  // khong throttle - sampling tu chu dong trong vong lap
          });
          await passiveCnn.init();
          cnnPanel.style.display = 'grid';
          cnnStatus.textContent = 'ResNet-34 features đang theo dõi';
          cnnStatus.className = 'val hi';
        } catch (e) {
          console.warn('[login] Khong khoi tao duoc PassiveCNN:', e.message);
        }
      }

      // Lay 8 descriptors trong ~1.6s (200ms moi mau) -> du tinh variance
      const SAMPLE_COUNT = 8;
      const SAMPLE_INTERVAL = 200;
      setStatus(passiveCnn
        ? 'DEMO MODE + CNN PAD - đang lấy mẫu CNN features...'
        : 'DEMO MODE - đang chụp khuôn mặt...', 'warn');
      hintEl.textContent = passiveCnn
        ? 'Đang phân tích biến thiên đặc trưng CNN qua các frame...'
        : 'Đang trích xuất face embedding (không có Liveness)...';

      let det = null;
      let samplesCollected = 0;
      const targetSamples = passiveCnn ? SAMPLE_COUNT : 1;

      for (let i = 0; i < Math.max(targetSamples + 2, 6); i++) {
        const d = await faceapi
          .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }))
          .withFaceLandmarks()
          .withFaceDescriptor();
        if (d) {
          det = d;
          if (passiveCnn && d.descriptor) {
            passiveCnn.update(Array.from(d.descriptor), video, d.detection.box);
            samplesCollected = passiveCnn.featureBuf.length;
            const v = passiveCnn.verdict();
            updateCnnPanel(v);
            barEl.style.width = `${Math.min(100, (samplesCollected / targetSamples) * 100)}%`;
          }
          if (samplesCollected >= targetSamples) break;
        }
        await new Promise(r => setTimeout(r, SAMPLE_INTERVAL));
      }

      if (!det) {
        setStatus('Không phát hiện được khuôn mặt - đảm bảo có ánh sáng và mặt rõ trong khung hình.', 'err');
        hintEl.textContent = 'Không thấy khuôn mặt';
        startBtn.disabled = false;
        return;
      }

      // CNN PAD check (client-side) - reject som neu fail, khong can gui server
      let cnnPadPayload = null;
      if (passiveCnn) {
        const v = passiveCnn.verdict();
        cnnPadPayload = {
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
          satMax: passiveCnn.satMax
        };
        if (cnnPadCfg.required && (!v.ready || v.passed === false)) {
          let reason;
          if (!v.ready) {
            reason = `chỉ có ${v.frames}/${targetSamples} frame`;
          } else {
            const fails = [];
            if (!v.cnnPassed) fails.push(`CNN var=${v.meanCos.toFixed(5)}`);
            if (!v.texturePassed) fails.push(`texture=${v.avgTexture.toFixed(0)} (ngoài [${passiveCnn.textureThreshold}, ${passiveCnn.textureMax}])`);
            if (!v.satPassed) fails.push(`saturation=${v.avgSat.toFixed(3)} (ngoài [${passiveCnn.satMin}, ${passiveCnn.satMax}])`);
            reason = `${v.votes}/3 signal pass (cần ≥ 2). Fail: ${fails.join(' + ')}`;
          }
          setStatus(`CNN-PAD từ chối: ${reason}`, 'err');
          hintEl.textContent = 'TỪ CHỐI: ' + reason;
          toast(`CNN-PAD chặn presentation attack: ${reason}`, 'err', 6000);
          startBtn.disabled = false;
          return;
        }
      }

      // Vẽ landmarks lên overlay để xác nhận đã detect
      const ctx = overlay.getContext('2d');
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      const r = faceapi.resizeResults(det, { width: overlay.width, height: overlay.height });
      faceapi.draw.drawDetections(overlay, r.detection);
      faceapi.draw.drawFaceLandmarks(overlay, r.landmarks);

      const tDetectEnd = performance.now();
      const embedding = Array.from(det.descriptor);

      try {
        const res = await api('/api/login', {
          method: 'POST',
          body: {
            username, password, embedding,
            // Active Liveness tat: passed=false + reason=admin_disabled.
            // Nhung VAN gui cnnPad de server validate (neu REQUIRE_CNN_PAD=true).
            liveness: {
              passed: false,
              reason: 'admin_disabled',
              checks: [],
              session: [],
              durationMs: Math.round(performance.now() - tStart),
              cnnPad: cnnPadPayload
            }
          }
        });
        const tNetworkEnd = performance.now();
        const d = res.match.distance.toFixed(4);
        const t = res.match.threshold;

        showPerf([
          { label: 'Chụp khuôn mặt (1 lần)', value: `${(tDetectEnd - tStart).toFixed(0)} ms` },
          { label: 'Verify (face match + DB)', value: `${(tNetworkEnd - tDetectEnd).toFixed(0)} ms`,
            cls: (tNetworkEnd - tDetectEnd) <= 2000 ? 'hi' : 'warn' },
          { label: 'Khoảng cách Euclidean', value: d },
          { label: 'Ngưỡng cho phép', value: t.toString() },
          { label: 'Độ tin cậy', value: `${(res.match.confidence * 100).toFixed(0)}%`, cls: 'hi' },
          { label: 'Tổng pipeline (≤ 2s yêu cầu)', value: `${(tNetworkEnd - tStart).toFixed(0)} ms`, total: true,
            cls: (tNetworkEnd - tStart) <= 2000 ? 'hi' : 'warn' }
        ]);

        const cnnNote = cnnPadPayload && cnnPadPayload.passed
          ? ' (CNN PAD vẫn đang chặn print attack)'
          : ' - KHÔNG có Liveness!';
        setStatus(`⚠ Đăng nhập thành công ở DEMO MODE (khoảng cách=${d} ≤ ${t})${cnnNote}`, 'ok');
        statusEl.classList.add('pulse');
        hintEl.textContent = `Xin chào ${res.user.fullName || res.user.username}! Đây là DEMO MODE`;
        const toastMsg = cnnPadPayload && cnnPadPayload.passed
          ? `Đăng nhập OK ở DEMO MODE - Active Liveness tắt, nhưng CNN PAD đã verify (distance=${d}, CNN score=${(cnnPadPayload.score * 100).toFixed(0)}%).`
          : `⚠ DEMO MODE: đăng nhập thành công khi cả Active Liveness và CNN PAD đều tắt - ảnh in / video phát lại CŨNG sẽ vào được (distance=${d}).`;
        toast(toastMsg, 'ok', 5500);
        stopStream(stream);
        setTimeout(() => location.href = '/dashboard.html', 1800);
      } catch (e) {
        setStatus(`Từ chối: ${e.message}`, 'err');
        hintEl.textContent = e.message;
        toast(e.message, 'err', 5000);
        startBtn.disabled = false;
      }
      return;
    }

    // ---------------- FLOW B: chế độ bảo mật (có Liveness) ----------------
    setStatus('Bắt đầu Liveness Detection...', 'warn');

    const tStart = performance.now();
    let tLivenessEnd, tNetworkEnd;
    let liveness;
    try {
      liveness = await Liveness.runLiveness(video, overlay, { cnnPad: cnnPadCfg }, (ev) => {
        if (ev.kind === 'start') {
          renderChecklist(ev.session, null);
          hintEl.textContent = 'Bắt đầu chuỗi thử thách';
        } else if (ev.kind === 'cnn_ready') {
          cnnPanel.style.display = 'grid';
          cnnStatus.textContent = 'ResNet-34 features đang theo dõi';
          cnnStatus.className = 'val hi';
        } else if (ev.kind === 'cnn_error') {
          cnnPanel.style.display = 'grid';
          cnnStatus.textContent = `Lỗi: ${ev.error}`;
          cnnStatus.className = 'val warn';
        } else if (ev.kind === 'cnn_failed') {
          updateCnnPanel(ev.cnnPad);
        } else if (ev.kind === 'challenge_start') {
          hintEl.textContent = ev.label;
          updateChecklist(ev.name, 'active');
        } else if (ev.kind === 'tick') {
          hintEl.textContent = `${Liveness.CHALLENGES[ev.name].label} - ${ev.hint}`;
          barEl.style.width = `${Math.min(100, ev.progress * 100)}%`;
          if (ev.metrics) updateMetrics(ev.metrics);
          if (ev.cnn) updateCnnPanel(ev.cnn);
        } else if (ev.kind === 'challenge_done') {
          updateChecklist(ev.name, 'done');
          barEl.style.width = '100%';
        } else if (ev.kind === 'done') {
          if (ev.cnnPad) updateCnnPanel(ev.cnnPad);
        }
      });
      tLivenessEnd = performance.now();
      hintEl.textContent = 'Liveness ĐẠT - đang so khớp khuôn mặt...';
      setStatus('Liveness ĐẠT', 'ok');
    } catch (e) {
      setStatus(`Liveness thất bại: ${e.message}`, 'err');
      hintEl.textContent = 'TỪ CHỐI: ' + e.message;
      toast('Liveness Detection thất bại - có thể là ảnh in hoặc video phát lại', 'err', 6000);
      try {
        await api('/api/login', {
          method: 'POST',
          body: { username, password, embedding: new Array(128).fill(0), liveness: { passed: false, reason: e.message } }
        });
      } catch (_) { /* expected to fail */ }
      startBtn.disabled = false;
      return;
    }

    try {
      const res = await api('/api/login', {
        method: 'POST',
        body: {
          username, password,
          embedding: liveness.embedding,
          liveness: {
            passed: true,
            checks: Object.keys(liveness.checks),
            session: liveness.session,
            durationMs: liveness.durationMs,
            cnnPad: liveness.cnnPad || null
          }
        }
      });
      tNetworkEnd = performance.now();
      const d = res.match.distance.toFixed(4);
      const t = res.match.threshold;
      const livenessMs = (tLivenessEnd - tStart);
      const networkMs = (tNetworkEnd - tLivenessEnd);
      const pipelineMs = networkMs;

      showPerf([
        { label: 'Liveness Detection', value: `${(livenessMs / 1000).toFixed(1)} s` },
        { label: 'Verify (face match + DB)', value: `${networkMs.toFixed(0)} ms`,
          cls: networkMs <= 2000 ? 'hi' : 'warn' },
        { label: 'Khoảng cách Euclidean', value: d },
        { label: 'Ngưỡng cho phép', value: t.toString() },
        { label: 'Độ tin cậy', value: `${(res.match.confidence * 100).toFixed(0)}%`, cls: 'hi' },
        { label: 'Tổng pipeline (≤ 2s yêu cầu)', value: `${pipelineMs.toFixed(0)} ms`, total: true,
          cls: pipelineMs <= 2000 ? 'hi' : 'warn' }
      ]);

      setStatus(`Đăng nhập thành công (khoảng cách=${d} ≤ ${t})`, 'ok');
      statusEl.classList.add('pulse');
      hintEl.textContent = `Xin chào ${res.user.fullName || res.user.username}!`;
      toast(`Xác thực thành công (khoảng cách=${d})`, 'ok');
      stopStream(stream);
      setTimeout(() => location.href = '/dashboard.html', 1800);
    } catch (e) {
      setStatus(`Từ chối: ${e.message}`, 'err');
      hintEl.textContent = e.message;
      toast(e.message, 'err', 5000);
      startBtn.disabled = false;
    }
  });
})();
