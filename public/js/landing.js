/* Trang landing: live face mesh preview tùy chọn (bật/tắt) */
(function () {
  const startBtn = document.getElementById('startPreview');
  const stopBtn = document.getElementById('stopPreview');
  const video = document.getElementById('previewVideo');
  const canvas = document.getElementById('previewCanvas');
  const banner = document.getElementById('previewBanner');
  const status = document.getElementById('previewStatus');

  let stream = null;
  let active = false;
  let modelsLoaded = false;

  function setStatus(msg, type = 'muted') {
    // .muted là class của <p> để giữ font color phụ. type chỉ điều chỉnh inline color.
    status.className = 'muted';
    status.textContent = msg;
    status.style.color = type === 'err' ? 'var(--danger)'
                       : type === 'warn' ? 'var(--warn)'
                       : type === 'ok' ? 'var(--success)'
                       : '';
  }

  async function start() {
    startBtn.disabled = true;
    banner.style.display = 'block';
    banner.textContent = 'Đang tải models...';
    setStatus('Đang tải face-api.js models (~2.8 MB)...');

    try {
      if (!modelsLoaded) {
        await loadFaceApiModels({ withRecognition: false, withExpressions: false });
        modelsLoaded = true;
      }
      banner.textContent = 'Đang mở camera...';
      stream = await startWebcam(video);
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;

      active = true;
      startBtn.style.display = 'none';
      stopBtn.style.display = '';
      setStatus('Webcam đang chạy. Mọi xử lý chỉ diễn ra trong trình duyệt - không upload.', 'ok');
      banner.style.display = 'none';

      const ctx = canvas.getContext('2d');
      (async function loop() {
        while (active) {
          try {
            if (video.readyState >= 2 && !video.paused) {
              const det = await faceapi.detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 224 }))
                .withFaceLandmarks();
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              if (det) {
                const r = faceapi.resizeResults(det, { width: canvas.width, height: canvas.height });
                faceapi.draw.drawDetections(canvas, r.detection);
                faceapi.draw.drawFaceLandmarks(canvas, r.landmarks);
              }
            }
          } catch (_) {}
          await new Promise(r => setTimeout(r, 120));
        }
      })();
    } catch (e) {
      console.error(e);
      setStatus('Lỗi: ' + e.message, 'err');
      banner.style.display = 'none';
      startBtn.disabled = false;
    }
  }

  function stop() {
    active = false;
    stopStream(stream);
    stream = null;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    startBtn.style.display = '';
    startBtn.disabled = false;
    stopBtn.style.display = 'none';
    setStatus('Webcam đã tắt - không có dữ liệu nào được gửi đi.', 'muted');
  }

  startBtn.addEventListener('click', start);
  stopBtn.addEventListener('click', stop);
  window.addEventListener('beforeunload', stop);
})();
