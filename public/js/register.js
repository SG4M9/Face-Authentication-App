/* Trang đăng ký: chụp 5 mẫu khuôn mặt -> gửi embedding 128 chiều lên server */
(async function () {
  const SAMPLES_NEEDED = 5;
  const video = document.getElementById('video');
  const overlay = document.getElementById('overlay');
  const captureBtn = document.getElementById('capture');
  const resetBtn = document.getElementById('reset');
  const submitBtn = document.getElementById('submit');
  const statusEl = document.getElementById('status');
  const hintEl = document.getElementById('hint');
  const barEl = document.getElementById('bar');

  let stream = null;
  let descriptors = [];
  let previewActive = true;
  window.addEventListener('beforeunload', () => { previewActive = false; });

  function setStatus(msg, type = 'muted') {
    statusEl.className = `status ${type}`;
    statusEl.textContent = msg;
  }
  function updateBar() {
    const pct = (descriptors.length / SAMPLES_NEEDED) * 100;
    barEl.style.width = `${pct}%`;
    captureBtn.textContent = `Chụp khuôn mặt (${descriptors.length}/${SAMPLES_NEEDED})`;
    submitBtn.disabled = descriptors.length < SAMPLES_NEEDED;
  }

  try {
    setStatus('Đang tải models của face-api.js...', 'warn');
    await loadFaceApiModels({ withExpressions: false });
    setStatus('Models OK. Đang mở camera...', 'warn');
    stream = await startWebcam(video);
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
    setStatus('Sẵn sàng chụp mẫu khuôn mặt', 'ok');
    hintEl.textContent = 'Nhìn thẳng vào camera và bấm "Chụp khuôn mặt"';
    captureBtn.disabled = false;
  } catch (e) {
    console.error(e);
    setStatus(`Lỗi: ${e.message}`, 'err');
    toast(`Không khởi tạo được camera: ${e.message}`, 'err', 6000);
    return;
  }

  // Vẽ preview liên tục - dừng khi previewActive=false (rời trang hoặc đăng ký xong)
  const ctx = overlay.getContext('2d');
  (async function previewLoop() {
    while (previewActive) {
      try {
        if (video.readyState >= 2 && !video.paused) {
          const det = await faceapi.detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 224 }))
            .withFaceLandmarks();
          ctx.clearRect(0, 0, overlay.width, overlay.height);
          if (det) {
            const r = faceapi.resizeResults(det, { width: overlay.width, height: overlay.height });
            faceapi.draw.drawDetections(overlay, r.detection);
            faceapi.draw.drawFaceLandmarks(overlay, r.landmarks);
          }
        }
      } catch (_) { /* video bi stop hoac chua san sang */ }
      await new Promise(r => setTimeout(r, 150));
    }
  })();

  captureBtn.addEventListener('click', async () => {
    captureBtn.disabled = true;
    setStatus('Đang trích xuất embedding...', 'warn');
    try {
      const det = await faceapi
        .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }))
        .withFaceLandmarks()
        .withFaceDescriptor();
      if (!det) throw new Error('Không phát hiện được khuôn mặt. Vui lòng nhìn thẳng và đủ ánh sáng.');
      descriptors.push(Array.from(det.descriptor));
      updateBar();
      setStatus(`Đã chụp ${descriptors.length}/${SAMPLES_NEEDED}`, 'ok');
      hintEl.textContent = descriptors.length < SAMPLES_NEEDED
        ? `Đổi tư thế (nghiêng nhẹ, cười, mím môi) rồi bấm chụp tiếp (${descriptors.length}/${SAMPLES_NEEDED})`
        : 'Đã đủ mẫu - bấm "Hoàn tất đăng ký"';
    } catch (e) {
      setStatus(`Lỗi: ${e.message}`, 'err');
    } finally {
      captureBtn.disabled = descriptors.length >= SAMPLES_NEEDED;
    }
  });

  resetBtn.addEventListener('click', () => {
    descriptors = [];
    updateBar();
    setStatus('Đã reset, hãy chụp lại từ đầu', 'muted');
    hintEl.textContent = 'Nhìn thẳng vào camera và bấm "Chụp khuôn mặt"';
    captureBtn.disabled = false;
  });

  submitBtn.addEventListener('click', async () => {
    const username = document.getElementById('username').value.trim();
    const fullName = document.getElementById('fullName').value.trim();
    const password = document.getElementById('password').value;
    if (!username || !password) return toast('Hãy nhập đầy đủ tên đăng nhập và mật khẩu', 'err');
    if (descriptors.length < SAMPLES_NEEDED) return toast('Chưa đủ mẫu khuôn mặt', 'err');

    submitBtn.disabled = true;
    setStatus('Đang gửi đăng ký...', 'warn');
    try {
      const res = await api('/api/register', {
        method: 'POST',
        body: { username, fullName, password, embeddings: descriptors }
      });
      setStatus(`Tạo tài khoản thành công (id=${res.userId}, vai trò=${res.role})`, 'ok');
      toast('Đăng ký thành công - chuyển đến trang đăng nhập...', 'ok');
      previewActive = false;
      stopStream(stream);
      setTimeout(() => location.href = '/login.html', 1200);
    } catch (e) {
      setStatus(`Lỗi: ${e.message}`, 'err');
      toast(e.message, 'err', 5000);
      submitBtn.disabled = false;
    }
  });
})();
