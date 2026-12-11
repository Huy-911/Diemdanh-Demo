/**
 * NFC ATTENDANCE SCANNER (DiemdanhTKT)
 * Hỗ trợ 3 phương thức quét thẻ NFC:
 *  1. Web NFC API trực tiếp trên Chrome Android (HTTPS / localhost).
 *  2. NFC Bridge Server cục bộ (http://127.0.0.1:5056) nhận UID từ app Android / ESP32 / đầu đọc.
 *  3. Đầu đọc USB NFC/RFID giả lập bàn phím (HID Keyboard Wedge) hoặc nhập thủ công.
 */
(function () {
  "use strict";

  const BRIDGE_URL_STORAGE_KEY = "dd_nfc_bridge_url_v1";
  const LOCAL_MAP_STORAGE_KEY = "dd_nfc_uid_map_v1";
  const DEFAULT_BRIDGE_URL = "http://127.0.0.1:5056";

  let isScanningActive = false;
  let webNfcAbortController = null;
  let bridgePollTimer = null;
  let lastBridgeSeq = 0;
  let lastScannedKey = "";
  let lastScannedAt = 0;
  let uidMapCache = {};

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeUid(rawUid) {
    return String(rawUid || "")
      .trim()
      .replace(/[:\-\s]/g, "")
      .toUpperCase();
  }

  function getBridgeUrl() {
    try {
      const saved = localStorage.getItem(BRIDGE_URL_STORAGE_KEY);
      if (saved && saved.trim()) return saved.trim().replace(/\/+$/, "");
    } catch (_e) {}
    return DEFAULT_BRIDGE_URL;
  }

  function setBridgeUrl(url) {
    try {
      localStorage.setItem(BRIDGE_URL_STORAGE_KEY, String(url || DEFAULT_BRIDGE_URL).trim().replace(/\/+$/, ""));
    } catch (_e) {}
  }

  function loadLocalUidMap() {
    try {
      const raw = localStorage.getItem(LOCAL_MAP_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_e) {
      return {};
    }
  }

  function saveLocalUidMap(mapObj) {
    try {
      localStorage.setItem(LOCAL_MAP_STORAGE_KEY, JSON.stringify(mapObj || {}));
    } catch (_e) {}
  }

  function playBeep(success = true) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = success ? 960 : 310;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      setTimeout(() => {
        osc.stop();
        ctx.close().catch(() => {});
      }, success ? 120 : 220);
    } catch (_e) {}
  }

  async function syncUidMapFromSupabase() {
    uidMapCache = loadLocalUidMap();
    try {
      const cfg = window.DIEMDANH_SUPABASE_CONFIG;
      if (!cfg || !window.isSupabaseConfigured?.() || !window.supabase) return uidMapCache;
      const client = window.SupabaseService?.getClient?.() || window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
      const { data, error } = await client.from("nfc_cards").select("nfc_uid, mssv");
      if (!error && Array.isArray(data)) {
        for (const row of data) {
          const uid = normalizeUid(row.nfc_uid);
          if (uid && row.mssv) {
            uidMapCache[uid] = String(row.mssv).trim();
          }
        }
        saveLocalUidMap(uidMapCache);
      }
    } catch (_e) {
      // Bảng nfc_cards có thể chưa được tạo; vẫn dùng tốt với localStorage
    }
    return uidMapCache;
  }

  async function bindUidToStudent(rawUid, mssv) {
    const uid = normalizeUid(rawUid);
    const cleanMssv = String(mssv || "").trim();
    if (!uid || !cleanMssv) throw new Error("Thiếu UID thẻ NFC hoặc MSSV.");

    uidMapCache[uid] = cleanMssv;
    saveLocalUidMap(uidMapCache);

    try {
      const cfg = window.DIEMDANH_SUPABASE_CONFIG;
      if (cfg && window.isSupabaseConfigured?.() && window.supabase) {
        const client = window.SupabaseService?.getClient?.() || window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
        await client.from("nfc_cards").upsert(
          { nfc_uid: uid, mssv: cleanMssv },
          { onConflict: "nfc_uid" }
        );
      }
    } catch (_e) {
      // Fallback localStorage đã lưu
    }
    return uid;
  }

  function resolveMssvFromNfcPayload({ uid, ndefText }, students) {
    const cleanText = String(ndefText || "").trim();
    if (cleanText) {
      const direct = students.find(
        (s) => String(s.mssv || "").trim().toLowerCase() === cleanText.toLowerCase()
      );
      if (direct) return direct.mssv;

      const matches = cleanText.match(/\d{8,12}/g) || [];
      for (const candidate of matches) {
        const found = students.find((s) => String(s.mssv || "").trim() === candidate);
        if (found) return found.mssv;
      }
    }

    const normUid = normalizeUid(uid);
    if (normUid) {
      if (uidMapCache[normUid]) return uidMapCache[normUid];

      // Cho phép nhập trực tiếp MSSV vào ô UID/USB reader
      const directUidAsMssv = students.find(
        (s) => String(s.mssv || "").trim().toUpperCase() === normUid
      );
      if (directUidAsMssv) return directUidAsMssv.mssv;
    }

    return "";
  }

  async function stop() {
    isScanningActive = false;
    if (bridgePollTimer) {
      clearInterval(bridgePollTimer);
      bridgePollTimer = null;
    }
    if (webNfcAbortController) {
      try {
        webNfcAbortController.abort();
      } catch (_e) {}
      webNfcAbortController = null;
    }
  }

  async function startNfcScannerView({
    ws,
    getAttendanceList,
    getAllStudents,
    getAttendance,
    formatDateTimeNow,
    onExit
  }) {
    if (!ws) return;
    await stop();
    isScanningActive = true;
    lastScannedKey = "";
    lastScannedAt = 0;

    const getStudents = typeof getAllStudents === "function" ? getAllStudents : getAttendanceList;
    let scanHistoryCount = 0;
    let pendingBindUid = "";

    await syncUidMapFromSupabase();
    const hasWebNfc = typeof window !== "undefined" && "NDEFReader" in window;

    ws.innerHTML = `
      <div class="panel-header" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
        <div>
          <h2 class="panel-title" style="margin:0;">📶 Quét Thẻ NFC Điểm Danh</h2>
          <div id="nfc-status-subtitle" style="font-size:12.5px; color:var(--text-muted); margin-top:4px;">
            Hỗ trợ Web NFC (Android Chrome), NFC Bridge Server (PC/App Android) & Đầu đọc USB NFC/RFID.
          </div>
        </div>
        <button id="btn-nfc-exit" class="btn-excel btn-excel-primary" type="button" style="margin-left:auto; padding:8px 18px; font-weight:700; font-size:13.5px;">
          ✅ Xác nhận
        </button>
      </div>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(310px, 1fr)); gap:14px; align-items:start;">
        <div class="excel-card" style="margin-bottom:0;">
          <div style="font-weight:700; font-size:13.5px; color:var(--excel-green-dark); margin-bottom:10px;">
            Kết Nối Đầu Đọc NFC
          </div>

          <div style="display:flex; flex-direction:column; gap:10px;">
            <div style="padding:10px; border:1px solid var(--border); border-radius:6px; background:#f8fafc;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                <strong style="font-size:12.5px;">1. Web NFC (Điện thoại Android Chrome)</strong>
                <button id="btn-start-webnfc" class="btn-excel btn-excel-secondary" type="button" style="font-size:12px;" ${hasWebNfc ? "" : "disabled"}>
                  ${hasWebNfc ? "📶 Bật Web NFC" : "Không hỗ trợ trên thiết bị này"}
                </button>
              </div>
              <div id="webnfc-status" style="font-size:12px; color:var(--text-muted); margin-top:6px;">
                ${hasWebNfc ? "Nhấn 'Bật Web NFC' và chạm thẻ vào mặt lưng điện thoại." : "Trình duyệt máy tính không có Web NFC; hãy dùng Bridge Server hoặc đầu đọc USB bên dưới."}
              </div>
            </div>

            <div style="padding:10px; border:1px solid var(--border); border-radius:6px; background:#f8fafc;">
              <div style="font-weight:700; font-size:12.5px; margin-bottom:6px;">2. NFC Bridge Server (App Android / ESP32 -> PC)</div>
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <input id="nfc-bridge-url" class="excel-input" type="text" value="${escapeHtml(getBridgeUrl())}" style="flex:1; min-width:170px; font-size:12px;" />
                <button id="btn-nfc-bridge-toggle" class="btn-excel btn-excel-primary" type="button" style="font-size:12px;">Kết nối Bridge</button>
              </div>
              <div id="nfc-bridge-status" style="font-size:12px; color:var(--text-muted); margin-top:6px;">
                Chưa kết nối. Chạy <code>start_nfc_server.bat</code> để nhận thẻ từ điện thoại Android.
              </div>
            </div>

            <div style="padding:10px; border:1px solid var(--border); border-radius:6px; background:#f8fafc;">
              <div style="font-weight:700; font-size:12.5px; margin-bottom:6px;">3. Đầu đọc USB NFC/RFID hoặc Nhập thủ công</div>
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <input id="nfc-manual-input" class="excel-input" type="text" placeholder="Đặt con trỏ vào đây để quẹt USB hoặc nhập UID/MSSV..." style="flex:1; min-width:180px; font-size:12.5px;" autocomplete="off" />
                <button id="btn-nfc-manual-submit" class="btn-excel btn-excel-secondary" type="button" style="font-size:12.5px;">Kiểm tra</button>
              </div>
            </div>
          </div>
        </div>

        <div class="excel-card" style="margin-bottom:0;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
            <strong style="font-size:14px; color:var(--excel-green-dark);">Thông Tin Sinh Viên Vừa Quét</strong>
            <span id="nfc-scan-counter" class="status-pill status-pending">Đã quét: 0</span>
          </div>

          <div class="excel-form-grid" style="margin-bottom:12px;">
            <div class="excel-form-row">
              <label class="excel-cell-label" for="nfc-result-name">Họ và tên</label>
              <div class="excel-cell-input">
                <input id="nfc-result-name" type="text" readonly value="" placeholder="Chờ quẹt thẻ NFC..." style="font-weight:700; color:var(--excel-green-dark);" />
              </div>
            </div>
            <div class="excel-form-row">
              <label class="excel-cell-label" for="nfc-result-mssv">MSSV</label>
              <div class="excel-cell-input">
                <input id="nfc-result-mssv" type="text" readonly value="" placeholder="Chờ quẹt thẻ NFC..." style="font-weight:700;" />
              </div>
            </div>
            <div class="excel-form-row">
              <label class="excel-cell-label" for="nfc-result-uid">UID Thẻ</label>
              <div class="excel-cell-input">
                <input id="nfc-result-uid" type="text" readonly value="" placeholder="VD: 04A1B2C3" />
              </div>
            </div>
            <div class="excel-form-row">
              <label class="excel-cell-label" for="nfc-result-datetime">Ngày giờ phút</label>
              <div class="excel-cell-input">
                <input id="nfc-result-datetime" type="text" readonly value="" placeholder="dd/mm/yyyy HH:MM:SS" />
              </div>
            </div>
          </div>

          <div id="nfc-bind-box" style="display:none; padding:10px; border:1px dashed #2563eb; border-radius:6px; background:#eff6ff; margin-bottom:10px;">
            <div style="font-size:12.5px; font-weight:700; color:#1d4ed8; margin-bottom:6px;">
              🔗 Thẻ NFC chưa được gán cho sinh viên nào
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
              <input id="nfc-bind-mssv" class="excel-input" type="text" placeholder="Nhập MSSV để gán cho thẻ này..." style="flex:1; min-width:160px; font-size:12.5px;" />
              <button id="btn-nfc-bind-save" class="btn-excel btn-excel-primary" type="button" style="font-size:12.5px;">Gán &amp; Điểm danh</button>
            </div>
          </div>

          <div id="nfc-scan-feedback" class="checkin-result-banner banner-info" style="margin-top:0;">
            <span>📶 Sẵn sàng quét thẻ NFC sinh viên...</span>
          </div>
        </div>
      </div>
    `;

    const nameEl = document.getElementById("nfc-result-name");
    const mssvEl = document.getElementById("nfc-result-mssv");
    const uidEl = document.getElementById("nfc-result-uid");
    const dtEl = document.getElementById("nfc-result-datetime");
    const feedbackEl = document.getElementById("nfc-scan-feedback");
    const counterEl = document.getElementById("nfc-scan-counter");
    const bindBox = document.getElementById("nfc-bind-box");
    const bindMssvInput = document.getElementById("nfc-bind-mssv");
    const manualInput = document.getElementById("nfc-manual-input");

    async function handleNfcScan({ uid = "", ndefText = "", source = "manual" }) {
      if (!isScanningActive) return;
      const normUid = normalizeUid(uid);
      const dedupKey = normUid || String(ndefText || "").trim();
      if (!dedupKey) return;

      const nowMs = Date.now();
      if (dedupKey === lastScannedKey && nowMs - lastScannedAt < 2000) {
        return;
      }
      lastScannedKey = dedupKey;
      lastScannedAt = nowMs;

      const now = formatDateTimeNow();
      const students = getStudents() || [];
      const matchedMssv = resolveMssvFromNfcPayload({ uid: normUid, ndefText }, students);

      if (uidEl) uidEl.value = normUid || "(NDEF)";
      if (dtEl) dtEl.value = `${now.date} ${now.time}`;

      if (!matchedMssv) {
        playBeep(false);
        pendingBindUid = normUid;
        if (nameEl) nameEl.value = "Thẻ chưa liên kết";
        if (mssvEl) mssvEl.value = "";
        if (bindBox && normUid) {
          bindBox.style.display = "block";
          bindMssvInput?.focus();
        }
        if (feedbackEl) {
          feedbackEl.className = "checkin-result-banner banner-error";
          feedbackEl.innerHTML = `<span>⚠️ Chưa có sinh viên nào gắn với thẻ <strong>${escapeHtml(dedupKey)}</strong> (${escapeHtml(source)}). Hãy nhập MSSV ở khung trên để gán thẻ.</span>`;
        }
        return;
      }

      const stu = students.find(
        (s) => String(s.mssv || "").trim().toLowerCase() === String(matchedMssv).trim().toLowerCase()
      );
      if (!stu) {
        playBeep(false);
        if (nameEl) nameEl.value = "Không tìm thấy sinh viên";
        if (mssvEl) mssvEl.value = matchedMssv;
        if (feedbackEl) {
          feedbackEl.className = "checkin-result-banner banner-error";
          feedbackEl.innerHTML = `<span>❌ Không tìm thấy MSSV <strong>${escapeHtml(matchedMssv)}</strong> trong danh sách điểm danh.</span>`;
        }
        return;
      }

      if (bindBox) bindBox.style.display = "none";
      pendingBindUid = "";
      if (nameEl) nameEl.value = stu.name || "";
      if (mssvEl) mssvEl.value = stu.mssv || "";

      const attendance = getAttendance();
      const alreadyChecked = Boolean(attendance[stu.mssv]);

      try {
        await window.SupabaseService.checkinStudent(stu, now);
        playBeep(true);
        scanHistoryCount++;
        if (counterEl) {
          counterEl.className = "status-pill status-ok";
          counterEl.textContent = `Đã quét: ${scanHistoryCount}`;
        }
        if (feedbackEl) {
          feedbackEl.className = "checkin-result-banner banner-success";
          feedbackEl.innerHTML = alreadyChecked
            ? `<span>✅ Cập nhật điểm danh NFC: <strong>${escapeHtml(stu.name)}</strong> (${escapeHtml(stu.mssv)}) lúc <strong>${now.date} ${now.time}</strong></span>`
            : `<span>✅ Điểm danh NFC thành công: <strong>${escapeHtml(stu.name)}</strong> (${escapeHtml(stu.mssv)}) lúc <strong>${now.date} ${now.time}</strong></span>`;
        }
      } catch (err) {
        playBeep(false);
        if (feedbackEl) {
          feedbackEl.className = "checkin-result-banner banner-error";
          feedbackEl.innerHTML = `<span>❌ Lỗi lưu điểm danh: ${escapeHtml(err.message || err)}</span>`;
        }
      }
    }

    async function startBridgePolling() {
      const urlInput = document.getElementById("nfc-bridge-url");
      const bridgeStatusEl = document.getElementById("nfc-bridge-status");
      const baseUrl = (urlInput?.value || getBridgeUrl()).trim().replace(/\/+$/, "");
      setBridgeUrl(baseUrl);

      if (bridgePollTimer) {
        clearInterval(bridgePollTimer);
        bridgePollTimer = null;
      }

      try {
        const res = await fetch(`${baseUrl}/health`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const info = await res.json();
        lastBridgeSeq = Number(info.last_seq || 0);
        if (bridgeStatusEl) {
          bridgeStatusEl.innerHTML = `🟢 Đã kết nối Bridge Server tại <code>${escapeHtml(baseUrl)}</code>`;
        }
      } catch (err) {
        if (bridgeStatusEl) {
          bridgeStatusEl.innerHTML = `❌ Không kết nối được Bridge Server (${escapeHtml(err.message || err)}). Hãy chạy <code>start_nfc_server.bat</code>.`;
        }
        return;
      }

      bridgePollTimer = setInterval(async () => {
        if (!isScanningActive) return;
        try {
          const res = await fetch(`${baseUrl}/api/nfc/latest?since=${lastBridgeSeq}`);
          if (!res.ok) return;
          const data = await res.json();
          if (Array.isArray(data.events)) {
            for (const ev of data.events) {
              if (Number(ev.seq || 0) > lastBridgeSeq) {
                lastBridgeSeq = Number(ev.seq);
                await handleNfcScan({
                  uid: ev.uid || "",
                  ndefText: ev.ndef || "",
                  source: ev.source || "bridge"
                });
              }
            }
          }
        } catch (_e) {}
      }, 450);
    }

    async function startWebNfc() {
      const webNfcStatusEl = document.getElementById("webnfc-status");
      if (!("NDEFReader" in window)) return;
      try {
        if (webNfcAbortController) webNfcAbortController.abort();
        webNfcAbortController = new AbortController();
        const reader = new window.NDEFReader();
        await reader.scan({ signal: webNfcAbortController.signal });
        if (webNfcStatusEl) {
          webNfcStatusEl.textContent = "🟢 Web NFC đang hoạt động! Chạm thẻ sinh viên vào mặt lưng điện thoại.";
        }
        reader.addEventListener("reading", ({ serialNumber, message }) => {
          let ndefText = "";
          try {
            const decoder = new TextDecoder();
            for (const record of message?.records || []) {
              if (record.recordType === "text" || record.recordType === "url") {
                ndefText += " " + decoder.decode(record.data);
              }
            }
          } catch (_e) {}
          handleNfcScan({ uid: serialNumber || "", ndefText: ndefText.trim(), source: "web-nfc" });
        });
        reader.addEventListener("readingerror", () => {
          if (webNfcStatusEl) {
            webNfcStatusEl.textContent = "⚠️ Không đọc được thẻ NFC, hãy giữ thẻ ổn định thêm 1 giây.";
          }
        });
      } catch (err) {
        if (webNfcStatusEl) {
          webNfcStatusEl.textContent = `❌ Lỗi Web NFC: ${err?.message || err}`;
        }
      }
    }

    document.getElementById("btn-nfc-exit")?.addEventListener("click", async () => {
      await stop();
      if (typeof onExit === "function") onExit();
    });

    document.getElementById("btn-start-webnfc")?.addEventListener("click", startWebNfc);
    document.getElementById("btn-nfc-bridge-toggle")?.addEventListener("click", startBridgePolling);

    const submitManual = () => {
      const val = manualInput?.value?.trim() || "";
      if (!val) return;
      manualInput.value = "";
      handleNfcScan({ uid: val, ndefText: val, source: "usb/manual" });
    };
    document.getElementById("btn-nfc-manual-submit")?.addEventListener("click", submitManual);
    manualInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitManual();
      }
    });

    document.getElementById("btn-nfc-bind-save")?.addEventListener("click", async () => {
      const mssv = bindMssvInput?.value?.trim() || "";
      if (!pendingBindUid || !mssv) return;
      try {
        await bindUidToStudent(pendingBindUid, mssv);
        const uidToScan = pendingBindUid;
        lastScannedKey = "";
        await handleNfcScan({ uid: uidToScan, source: "bind" });
      } catch (err) {
        if (feedbackEl) {
          feedbackEl.className = "checkin-result-banner banner-error";
          feedbackEl.innerHTML = `<span>❌ Lỗi gán thẻ: ${escapeHtml(err.message || err)}</span>`;
        }
      }
    });

    // Tự động thử kết nối Bridge Server nếu đang chạy sẵn ở localhost
    startBridgePolling().catch(() => {});
    setTimeout(() => manualInput?.focus(), 80);
  }

  window.NfcAttendance = {
    startNfcScannerView,
    stop,
    normalizeUid,
    bindUidToStudent
  };
})();
