/*
 * Demo Attack Page - mô phỏng các kịch bản tấn công bằng raw POST /api/login.
 * Mỗi kịch bản tự build payload và đo response để chứng minh các lớp phòng thủ.
 */
(function () {
  // Tạo embedding ngẫu nhiên (đại diện cho khuôn mặt khác hoặc dữ liệu rác)
  function randomEmbedding(seed = Math.random() * 1e9) {
    const arr = new Array(128);
    let s = seed;
    for (let i = 0; i < 128; i++) {
      s = (s * 9301 + 49297) % 233280;
      arr[i] = (s / 233280 - 0.5) * 0.5;
    }
    return arr;
  }

  /**
   * Phân tích phản hồi từ server để biết LỚP PHÒNG THỦ NÀO đã chặn:
   *   - "creds"  : sai username/password (KHÔNG phải defense layer thực thụ)
   *   - "rate"   : bị rate-limiter hoặc lockout
   *   - "live"   : Liveness Detection chặn
   *   - "face"   : Face match chặn
   *   - "input"  : Validation đầu vào chặn
   */
  function classifyDefense(status, body) {
    const err = (body && body.error) || '';
    if (status === 423 || /quá nhiều|tạm khóa/i.test(err)) return 'rate';
    if (/sai thông tin đăng nhập/i.test(err)) return 'creds';
    if (/embedding chứa giá trị|thiếu thông tin/i.test(err)) return 'input';
    if (/người thật|liveness/i.test(err)) return 'live';
    if (/khuôn mặt không khớp/i.test(err)) return 'face';
    return 'other';
  }

  function defenseLabel(layer) {
    return ({
      rate: '🚦 Rate limit / Account lockout',
      creds: '🔑 Lớp 1: Mật khẩu (KHÔNG phải defense thực thụ - test user/pass sai)',
      input: '🧹 Validation đầu vào (input sanitization)',
      live: '🎭 Lớp 2: Liveness Detection',
      face: '👤 Lớp 3: Face match (Euclidean distance)',
      other: 'Khác'
    })[layer] || 'Khác';
  }

  /** Định nghĩa các kịch bản tấn công + phòng thủ tương ứng. */
  const SCENARIOS = [
    {
      id: 'no-liveness',
      title: '1. Print Attack - không có liveness',
      attack: 'Kẻ tấn công cầm ảnh chân dung in giấy đưa trước camera, nhưng client gửi liveness.passed=false (giả lập trường hợp PAD không hoạt động).',
      expectation: 'Server từ chối: thiếu Liveness Detection. Kẻ tấn công không vào được dù có đúng password.',
      defense: 'live',
      build(creds) {
        return {
          username: creds.username, password: creds.password,
          embedding: randomEmbedding(),
          liveness: { passed: false }
        };
      }
    },
    {
      id: 'fake-liveness',
      title: '2. Bypass Liveness - chỉ có {passed:true}',
      attack: 'Kẻ tấn công đã đọc source code, biết server check field liveness.passed. Họ POST { liveness: { passed: true } } trực tiếp.',
      expectation: 'Server vẫn từ chối: plausibility check yêu cầu ≥ 2 challenges đã hoàn thành.',
      defense: 'live',
      build(creds) {
        return {
          username: creds.username, password: creds.password,
          embedding: randomEmbedding(),
          liveness: { passed: true }
        };
      }
    },
    {
      id: 'instant-replay',
      title: '3. Replay quá nhanh - durationMs giả',
      attack: 'Kẻ tấn công gửi liveness payload có vẻ hợp lệ nhưng durationMs=500 (0.5 giây - không thực tế cho người thật).',
      expectation: 'Server từ chối: durationMs phải ≥ 2.5 giây.',
      defense: 'live',
      build(creds) {
        return {
          username: creds.username, password: creds.password,
          embedding: randomEmbedding(),
          liveness: { passed: true, checks: ['blink', 'smile'], session: ['blink', 'smile'], durationMs: 500 }
        };
      }
    },
    {
      id: 'duplicate-challenges',
      title: '4. Challenge trùng lặp',
      attack: 'Kẻ tấn công gửi cùng một challenge 2 lần để qua check số lượng.',
      expectation: 'Server từ chối: duplicate detection.',
      defense: 'live',
      build(creds) {
        return {
          username: creds.username, password: creds.password,
          embedding: randomEmbedding(),
          liveness: { passed: true, checks: ['blink', 'blink'], session: ['blink', 'blink'], durationMs: 5000 }
        };
      }
    },
    {
      id: 'unknown-challenge',
      title: '5. Tự bịa challenge name',
      attack: 'Kẻ tấn công bịa ra tên challenge không tồn tại trong pool.',
      expectation: 'Server từ chối: challenge name không nằm trong whitelist.',
      defense: 'live',
      build(creds) {
        return {
          username: creds.username, password: creds.password,
          embedding: randomEmbedding(),
          liveness: { passed: true, checks: ['admin_bypass', 'hack'], session: ['admin_bypass', 'hack'], durationMs: 5000 }
        };
      }
    },
    {
      id: 'wrong-face',
      title: '6. Người khác (đã có password đúng + liveness pass thật)',
      attack: 'Kẻ tấn công có password đúng và là người sống thật trên camera. Liveness pass được. Nhưng KHUÔN MẶT KHÁC.',
      expectation: 'Server từ chối: face match thất bại - khoảng cách Euclidean lớn hơn ngưỡng.',
      defense: 'face',
      build(creds) {
        return {
          username: creds.username, password: creds.password,
          embedding: randomEmbedding(7919),
          liveness: { passed: true, checks: ['blink', 'smile', 'turnRight'], session: ['blink', 'smile', 'turnRight'], durationMs: 8000 }
        };
      }
    },
    {
      id: 'malformed-embedding',
      title: '7. Embedding chứa giá trị bất thường',
      attack: 'Kẻ tấn công gửi embedding có null/NaN/Infinity hoặc kích thước sai.',
      expectation: 'Server từ chối ngay từ tầng validation đầu vào.',
      defense: 'input',
      build(creds) {
        return {
          username: creds.username, password: creds.password,
          embedding: new Array(128).fill(null),
          liveness: { passed: true, checks: ['blink', 'smile'], session: ['blink', 'smile'], durationMs: 5000 }
        };
      }
    }
  ];

  function buildScenarioCard(s) {
    const wrap = document.createElement('div');
    wrap.className = 'card scenario-card';
    wrap.innerHTML = `
      <h3 style="margin-top:0;">${escapeHtml(s.title)}</h3>
      <p class="muted"><strong>🎯 Tấn công:</strong> ${escapeHtml(s.attack)}</p>
      <p class="muted"><strong>🛡️ Phòng thủ kỳ vọng:</strong> <code>${escapeHtml(defenseLabel(s.defense))}</code></p>
      <p class="muted"><strong>✅ Mong đợi:</strong> ${escapeHtml(s.expectation)}</p>
      <button class="btn" data-run="${s.id}">▶ Chạy kịch bản này</button>
      <div class="result" data-result="${s.id}" style="display:none;"></div>
    `;
    return wrap;
  }

  function ensureCreds() {
    const username = document.getElementById('targetUsername').value.trim();
    const password = document.getElementById('targetPassword').value;
    if (!username || !password) {
      toast('Hãy nhập username + mật khẩu mục tiêu trước (hoặc bấm "Tạo test user tự động" bên trên)', 'err', 5000);
      return null;
    }
    return { username, password };
  }

  async function runScenario(s) {
    const creds = ensureCreds();
    if (!creds) return;

    const resultEl = document.querySelector(`[data-result="${s.id}"]`);
    resultEl.style.display = 'block';
    resultEl.innerHTML = '<span class="status warn">Đang gửi request...</span>';

    const payload = s.build(creds);
    const tStart = performance.now();
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'include'
      });
      const ms = (performance.now() - tStart).toFixed(0);
      const body = await res.json().catch(() => ({}));

      const blocked = res.status >= 400;
      const layer = blocked ? classifyDefense(res.status, body) : null;
      const expected = layer === s.defense;

      // Verdict cụ thể: PASS = đúng layer mong đợi đã chặn
      let verdict;
      if (!blocked) {
        verdict = `<span class="status err">✗ KHÔNG CHẶN - tài khoản mục tiêu vào được! (HTTP ${res.status})</span>`;
      } else if (layer === 'creds') {
        verdict = `<span class="status warn">⚠ CHẶN nhưng vì SAI USERNAME/PASSWORD - test không hợp lệ (cần tạo test user trước)</span>`;
      } else if (expected) {
        verdict = `<span class="status ok">✓ ĐÚNG LỚP PHÒNG THỦ KÍCH HOẠT (HTTP ${res.status})</span>`;
      } else {
        verdict = `<span class="status warn">⚠ Đã chặn nhưng bởi lớp khác (HTTP ${res.status})</span>`;
      }

      resultEl.innerHTML = `
        <div class="result-head">${verdict} <span class="muted">${ms} ms</span></div>
        ${blocked ? `<div class="muted" style="margin: 6px 0;"><strong>Layer kích hoạt:</strong> ${escapeHtml(defenseLabel(layer))}</div>` : ''}
        <details>
          <summary class="muted" style="cursor:pointer;">📤 Request payload đã gửi</summary>
          <pre style="margin-top:8px; font-size:11px;">${escapeHtml(JSON.stringify({ ...payload, embedding: `[${payload.embedding.length} numbers...]` }, null, 2))}</pre>
        </details>
        <details open>
          <summary class="muted" style="cursor:pointer;">📥 Phản hồi từ server</summary>
          <pre style="margin-top:8px; font-size:12px;">HTTP ${res.status}\n${escapeHtml(JSON.stringify(body, null, 2))}</pre>
        </details>
      `;

      window._scenarioResults = window._scenarioResults || {};
      window._scenarioResults[s.id] = { blocked, layer, expected, status: res.status };
      updateSummary();
    } catch (e) {
      resultEl.innerHTML = `<span class="status err">Lỗi: ${escapeHtml(e.message)}</span>`;
    }
  }

  function updateSummary() {
    const r = window._scenarioResults || {};
    const total = SCENARIOS.length;
    const ran = Object.keys(r).length;
    const blocked = Object.values(r).filter(x => x.blocked).length;
    const correctLayer = Object.values(r).filter(x => x.blocked && x.expected).length;
    const credsOnly = Object.values(r).filter(x => x.layer === 'creds').length;
    const passed = ran - blocked;

    document.getElementById('summary').innerHTML = `
      <div class="stats-grid" style="margin: 0;">
        <div class="stat-card">
          <div class="stat-label">Tổng kịch bản</div>
          <div class="stat-value">${total}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Đã chạy</div>
          <div class="stat-value">${ran}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Đúng lớp phòng thủ</div>
          <div class="stat-value ok">${correctLayer}</div>
          <div class="stat-sub">${ran ? Math.round(correctLayer / ran * 100) : 0}% hợp lệ</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Server không chặn</div>
          <div class="stat-value ${passed > 0 ? 'err' : 'ok'}">${passed}</div>
          <div class="stat-sub">${passed === 0 && ran > 0 ? '✓ Tất cả attacks đều fail' : ran === 0 ? 'Chưa chạy' : '⚠ Cần xem lại'}</div>
        </div>
        ${credsOnly > 0 ? `
        <div class="stat-card">
          <div class="stat-label">Cảnh báo</div>
          <div class="stat-value warn">${credsOnly}</div>
          <div class="stat-sub">Chặn vì sai cred (test ko hợp lệ)</div>
        </div>` : ''}
      </div>
    `;
  }

  // ----- Auto-create test user (tránh báo "Sai thông tin đăng nhập" cho mọi attack) -----
  async function autoCreateTestUser() {
    const username = 'attack_demo_target';
    const password = 'demo_pass_2024';
    document.getElementById('targetUsername').value = username;
    document.getElementById('targetPassword').value = password;

    try {
      // Sinh embedding deterministic giống embedding sẽ dùng trong scenario "wrong-face"... thực ra cần KHÁC.
      // Embedding của test user ở đây sẽ KHÁC random embedding của attack -> face_mismatch sẽ trigger đúng.
      const embedding = new Array(128).fill(0).map((_, i) => Math.sin(i * 0.13) * 0.4);
      await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, fullName: 'Attack Demo Target', password, embeddings: [embedding] })
      });
      toast(`Đã tạo/đã có sẵn user "${username}" - giờ có thể chạy các kịch bản tấn công`, 'ok', 5000);
    } catch (e) {
      toast('Không tạo được test user: ' + e.message, 'err');
    }
  }

  // Render scenarios
  const container = document.getElementById('scenarios');
  for (const s of SCENARIOS) container.appendChild(buildScenarioCard(s));

  container.querySelectorAll('button[data-run]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.run;
      const s = SCENARIOS.find(x => x.id === id);
      if (s) runScenario(s);
    });
  });

  // Toolbar trên cùng: Auto-create + Run all
  const toolbar = document.createElement('div');
  toolbar.className = 'attack-toolbar';
  toolbar.innerHTML = `
    <button id="autoCreate" class="btn secondary">🪪 Tạo test user tự động</button>
    <button id="runAll" class="btn">▶▶ Chạy TẤT CẢ kịch bản tuần tự</button>
  `;
  container.parentNode.insertBefore(toolbar, container);

  document.getElementById('autoCreate').addEventListener('click', autoCreateTestUser);

  const runAllBtn = document.getElementById('runAll');
  runAllBtn.addEventListener('click', async () => {
    const creds = ensureCreds();
    if (!creds) return;
    runAllBtn.disabled = true;
    runAllBtn.textContent = 'Đang chạy...';
    for (const s of SCENARIOS) {
      await runScenario(s);
      await new Promise(r => setTimeout(r, 350));
    }
    runAllBtn.disabled = false;
    runAllBtn.textContent = '▶▶ Chạy lại TẤT CẢ kịch bản';
  });

  updateSummary();
})();
