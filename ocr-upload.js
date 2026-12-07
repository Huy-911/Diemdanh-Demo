/**
 * OCR BATCH CERTIFICATE UPLOAD & DEBUG ENGINE (Tesseract.js vie+eng)
 * - Chỉ dành cho Quản trị viên (role === 'admin').
 * - Hỗ trợ:
 *   1. Tự động phát hiện & tách 1 ảnh chứa nhiều giấy chứng nhận đặt cạnh nhau.
 *   2. Đọc đa bố cục (trái-phải, trên-dưới, có nhãn / không nhãn, tiếng Việt & tiếng Anh).
 *   3. Phân biệt Đơn vị/Viện/Institute với Lớp/Class/Chi hội.
 *   4. Chuẩn hóa độc lập: normalizeName(), normalizeMSSV(), normalizeClass().
 *   5. Đối chiếu tiếng Việt có dấu & tiếng Anh không dấu theo quy tắc an toàn tuyệt đối.
 *   6. Chế độ DEBUG OCR hiển thị ảnh đã tách, ảnh tiền xử lý, từng vùng OCR, tọa độ & kết quả đối chiếu.
 */
(function () {
  "use strict";

  const BATCH_YIELD_MS = 35;
  const ALLOWED_EXT_REGEX = /\.(jpe?g|png)$/i;
  const ALLOWED_MIMES = new Set(["image/jpeg", "image/jpg", "image/png"]);

  const NON_NAME_PHRASES_FOLDED = [
    "giay chung nhan",
    "chung nhan",
    "certificate",
    "giay khen",
    "bang khen",
    "truong dai hoc",
    "university",
    "cong nghe",
    "ky thuat",
    "hutech",
    "doan thanh nien",
    "hoi sinh vien",
    "ban chap hanh",
    "da tham gia",
    "da hoan thanh",
    "chuc mung",
    "tran trong",
    "ky ten",
    "chu tich",
    "bi thu",
    "hieu truong",
    "thanh pho ho chi minh",
    "ho chi minh city",
    "cong hoa xa hoi",
    "doc lap tu do hanh phuc",
    "don vi",
    "institute",
    "faculty"
  ];

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // ============================================================================
  // 1. BA HÀM CHUẨN HÓA ĐỘC LẬP
  // ============================================================================

  function normalizeName(str) {
    return String(str || "")
      .normalize("NFC")
      .replace(/[\u00A0\u1680\u2000-\u200B\u202F\u205F\u3000\s]+/g, " ")
      .trim()
      .toUpperCase();
  }

  function normalizeMSSV(str) {
    return String(str || "")
      .normalize("NFC")
      .replace(/[\u00A0\u2000-\u200B\u3000\s]+/g, "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase();
  }

  function normalizeClass(str) {
    return String(str || "")
      .normalize("NFC")
      .replace(/[\u00A0\u2000-\u200B\u3000\s]+/g, "")
      .replace(/[-_./]+/g, "")
      .replace(/[^A-Za-z0-9À-Ỹà-ỹ]/g, "")
      .toUpperCase();
  }

  function foldNameNoAccents(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .replace(/[\u00A0\u2000-\u200B\u3000\s]+/g, " ")
      .trim()
      .toUpperCase();
  }

  function foldForFilterOnly(str) {
    return foldNameNoAccents(str)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function stripNamePrefixes(rawName) {
    return String(rawName || "")
      .normalize("NFC")
      .replace(
        /^(HỌ VÀ TÊN|HỌ TÊN|SINH VIÊN|HỌC VIÊN|STUDENT|FULL NAME|NAME|BẠN|EM|ÔNG\/BÀ|ÔNG|BÀ|ANH|CHỊ|THÍ SINH)\s*[:\-]?\s*/i,
        ""
      )
      .replace(/^[:\-–—.,\s]+|[:\-–—.,\s]+$/g, "")
      .trim();
  }

  function hasOcrDigitConfusion(rawToken) {
    const clean = String(rawToken || "").trim();
    return /[OolISs]/.test(clean) && /\d/.test(clean);
  }

  function isLikelyNonName(rawText) {
    const folded = foldForFilterOnly(rawText);
    if (!folded) return true;
    return NON_NAME_PHRASES_FOLDED.some((p) => folded.includes(p));
  }

  function isStyledLikeName(rawText) {
    const letters = rawText.replace(/[^a-zA-ZÀ-ỹ]/g, "");
    if (!letters) return false;
    const upperCount = (letters.match(/[A-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠƯẠ-Ỹ]/g) || []).length;
    const upperRatio = upperCount / letters.length;
    const words = rawText.trim().split(/\s+/).filter(Boolean);
    const titleCaseWords = words.filter((w) => /^[A-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠƯẠ-Ỹ]/.test(w)).length;
    return upperRatio >= 0.75 || (words.length >= 2 && titleCaseWords === words.length);
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = new Array(n + 1);
    for (let j = 0; j <= n; j++) dp[j] = j;
    for (let i = 1; i <= m; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= n; j++) {
        const tmp = dp[j];
        dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
        prev = tmp;
      }
    }
    return dp[n];
  }

  function similarity(a, b) {
    if (!a || !b) return 0;
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return 1;
    return 1 - levenshtein(a, b) / maxLen;
  }

  async function computeFileHash(file) {
    try {
      if (window.crypto?.subtle) {
        const buf = await file.arrayBuffer();
        const hashBuf = await window.crypto.subtle.digest("SHA-256", buf);
        return Array.from(new Uint8Array(hashBuf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
      }
    } catch (e) {}
    return `${file.size}_${file.lastModified}_${file.type}`;
  }

  // ============================================================================
  // 2. ĐỌC ẢNH, TÁCH NHIỀU GIẤY CHỨNG NHẬN & TIỀN XỬ LÝ
  // ============================================================================

  async function loadOrientedImage(file) {
    if (typeof window.createImageBitmap === "function") {
      try {
        const bmp = await window.createImageBitmap(file, { imageOrientation: "from-image" });
        const canvas = document.createElement("canvas");
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        canvas.getContext("2d").drawImage(bmp, 0, 0);
        bmp.close();
        return canvas;
      } catch (e) {}
    }

    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.getContext("2d").drawImage(img, 0, 0);
        resolve(canvas);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Không đọc được file ảnh."));
      };
      img.src = url;
    });
  }

  function cropCanvas(sourceCanvas, x, y, w, h) {
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(w));
    out.height = Math.max(1, Math.round(h));
    out.getContext("2d").drawImage(
      sourceCanvas,
      Math.round(x),
      Math.round(y),
      Math.round(w),
      Math.round(h),
      0,
      0,
      out.width,
      out.height
    );
    return out;
  }

  /**
   * Phát hiện một ảnh có chứa nhiều giấy chứng nhận đặt cạnh nhau hay không.
   * Sử dụng mật độ biến thiên pixel theo cột ở vùng giữa để tìm rãnh ngăn cách.
   */
  function detectAndSplitCertificates(sourceCanvas) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const aspect = w / Math.max(1, h);

    // Nếu ảnh không đủ rộng (không phải 2 giấy đặt cạnh nhau), giữ nguyên 1 giấy
    if (aspect < 1.32) {
      return [
        {
          partIndex: 1,
          totalParts: 1,
          label: "Giấy duy nhất",
          canvas: sourceCanvas,
          thumbUrl: sourceCanvas.toDataURL("image/jpeg", 0.8)
        }
      ];
    }

    const sampleW = Math.min(480, w);
    const scale = sampleW / w;
    const sampleH = Math.max(40, Math.round(h * scale));

    const sc = document.createElement("canvas");
    sc.width = sampleW;
    sc.height = sampleH;
    const ctx = sc.getContext("2d");
    ctx.drawImage(sourceCanvas, 0, 0, sampleW, sampleH);
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data;

    // Tính độ biến thiên màu/nét theo từng cột ở khoảng 12%..88% chiều cao
    const y0 = Math.round(sampleH * 0.12);
    const y1 = Math.round(sampleH * 0.88);
    const colActivity = new Float32Array(sampleW);

    for (let x = 1; x < sampleW - 1; x++) {
      let diffSum = 0;
      for (let y = y0; y < y1; y += 2) {
        const idx = (y * sampleW + x) * 4;
        const prevIdx = (y * sampleW + (x - 1)) * 4;
        const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        const prevLum = 0.299 * data[prevIdx] + 0.587 * data[prevIdx + 1] + 0.114 * data[prevIdx + 2];
        diffSum += Math.abs(lum - prevLum);
      }
      colActivity[x] = diffSum / Math.max(1, (y1 - y0) / 2);
    }

    // Tính trung bình hoạt động bên trái (15%..35%) và bên phải (65%..85%)
    let leftAvg = 0;
    let rightAvg = 0;
    let cnt = 0;
    for (let x = Math.round(sampleW * 0.15); x < Math.round(sampleW * 0.35); x++) {
      leftAvg += colActivity[x];
      cnt++;
    }
    leftAvg /= Math.max(1, cnt);
    cnt = 0;
    for (let x = Math.round(sampleW * 0.65); x < Math.round(sampleW * 0.85); x++) {
      rightAvg += colActivity[x];
      cnt++;
    }
    rightAvg /= Math.max(1, cnt);

    // Tìm rãnh chia ở vùng giữa 38%..62%
    const searchStart = Math.round(sampleW * 0.38);
    const searchEnd = Math.round(sampleW * 0.62);
    let minVal = Infinity;
    let minX = Math.round(sampleW * 0.5);

    for (let x = searchStart; x <= searchEnd; x++) {
      // Trung bình trượt 5 cột để tránh nhiễu điểm ảnh đơn lẻ
      const smooth =
        (colActivity[x - 2] + colActivity[x - 1] + colActivity[x] + colActivity[x + 1] + colActivity[x + 2]) / 5;
      if (smooth < minVal) {
        minVal = smooth;
        minX = x;
      }
    }

    const sideAvg = Math.min(leftAvg, rightAvg);
    const hasClearGutter = sideAvg > 1.2 && minVal < sideAvg * 0.38;
    const isWideSideBySide = aspect >= 1.55 && minVal < sideAvg * 0.72;

    if (!hasClearGutter && !isWideSideBySide) {
      return [
        {
          partIndex: 1,
          totalParts: 1,
          label: "Giấy duy nhất",
          canvas: sourceCanvas,
          thumbUrl: sourceCanvas.toDataURL("image/jpeg", 0.8)
        }
      ];
    }

    const splitPx = Math.round(minX / scale);
    const leftCanvas = cropCanvas(sourceCanvas, 0, 0, splitPx, h);
    const rightCanvas = cropCanvas(sourceCanvas, splitPx, 0, w - splitPx, h);

    return [
      {
        partIndex: 1,
        totalParts: 2,
        label: "Giấy bên trái (1/2)",
        canvas: leftCanvas,
        thumbUrl: leftCanvas.toDataURL("image/jpeg", 0.8)
      },
      {
        partIndex: 2,
        totalParts: 2,
        label: "Giấy bên phải (2/2)",
        canvas: rightCanvas,
        thumbUrl: rightCanvas.toDataURL("image/jpeg", 0.8)
      }
    ];
  }

  function estimateAndDeskew(sourceCanvas) {
    const maxSampleW = 480;
    const scale = sourceCanvas.width > maxSampleW ? maxSampleW / sourceCanvas.width : 1;
    const sw = Math.max(40, Math.round(sourceCanvas.width * scale));
    const sh = Math.max(40, Math.round(sourceCanvas.height * scale));

    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
    const sctx = sampleCanvas.getContext("2d");
    sctx.drawImage(sourceCanvas, 0, 0, sw, sh);
    const data = sctx.getImageData(0, 0, sw, sh).data;

    const yStart = Math.round(sh * 0.2);
    const yEnd = Math.round(sh * 0.8);
    let bestAngle = 0;
    let bestScore = -1;

    for (let deg = -4; deg <= 4; deg += 1) {
      const rad = (deg * Math.PI) / 180;
      const tanA = Math.tan(rad);
      const rowSums = new Float32Array(sh);

      for (let y = yStart; y < yEnd; y += 2) {
        for (let x = 10; x < sw - 10; x += 3) {
          const sy = Math.round(y + (x - sw / 2) * tanA);
          if (sy < 0 || sy >= sh) continue;
          const idx = (sy * sw + x) * 4;
          const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
          if (lum < 165) rowSums[y] += 1;
        }
      }

      let variance = 0;
      for (let y = yStart; y < yEnd; y += 2) {
        variance += rowSums[y] * rowSums[y];
      }
      if (variance > bestScore) {
        bestScore = variance;
        bestAngle = deg;
      }
    }

    if (Math.abs(bestAngle) < 1) {
      return { canvas: sourceCanvas, skewAngle: 0 };
    }

    const out = document.createElement("canvas");
    out.width = sourceCanvas.width;
    out.height = sourceCanvas.height;
    const octx = out.getContext("2d");
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.translate(out.width / 2, out.height / 2);
    octx.rotate((-bestAngle * Math.PI) / 180);
    octx.drawImage(sourceCanvas, -out.width / 2, -out.height / 2);
    return { canvas: out, skewAngle: bestAngle };
  }

  function createRegionVariant(sourceCanvas, regionRect, variant) {
    const sx = Math.max(0, Math.round(sourceCanvas.width * regionRect.x));
    const sy = Math.max(0, Math.round(sourceCanvas.height * regionRect.y));
    const sw = Math.max(10, Math.round(sourceCanvas.width * regionRect.w));
    const sh = Math.max(10, Math.round(sourceCanvas.height * regionRect.h));

    const targetMinW = 1500;
    const scale = sw < targetMinW ? Math.min(2.6, targetMinW / sw) : 1;
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));

    const canvas = document.createElement("canvas");
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, dw, dh);

    const imgData = ctx.getImageData(0, 0, dw, dh);
    const d = imgData.data;
    const contrast = variant === "sharp" ? 1.36 : 1.16;
    const intercept = 128 * (1 - contrast);

    for (let i = 0; i < d.length; i += 4) {
      const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const val = Math.max(0, Math.min(255, gray * contrast + intercept));
      d[i] = val;
      d[i + 1] = val;
      d[i + 2] = val;
    }
    ctx.putImageData(imgData, 0, 0);

    return {
      canvas,
      width: dw,
      height: dh,
      regionRect,
      variant,
      previewUrl: canvas.toDataURL("image/jpeg", 0.72)
    };
  }

  const OCR_REGIONS = [
    { key: "middle_overall", label: "Vùng giữa tổng thể", x: 0.04, y: 0.18, w: 0.92, h: 0.62 },
    { key: "middle_center", label: "Vùng trung tâm", x: 0.06, y: 0.28, w: 0.88, h: 0.38 },
    { key: "middle_upper", label: "Vùng giữa phía trên", x: 0.06, y: 0.18, w: 0.88, h: 0.30 },
    { key: "middle_lower", label: "Vùng giữa phía dưới", x: 0.06, y: 0.46, w: 0.88, h: 0.34 },
    { key: "full_image", label: "Toàn bộ giấy", x: 0.0, y: 0.0, w: 1.0, h: 1.0 }
  ];

  // ============================================================================
  // 3. CHỈ MỤC SUPABASE & TRÍCH XUẤT ĐA BỐ CỤC (CÓ NHÃN / KHÔNG NHÃN / TRÁI-PHẢI)
  // ============================================================================

  function buildStudentIndex(students) {
    const byMssv = new Map();
    const byNormName = new Map();
    const byFoldedName = new Map();
    const knownClassesMap = new Map();
    const mssvLengths = new Set();
    const indexed = [];

    for (const s of students) {
      const nMssv = normalizeMSSV(s.mssv);
      const nName = normalizeName(s.name);
      const fName = foldNameNoAccents(s.name);
      const nClass = normalizeClass(s.lop);

      if (nMssv) {
        byMssv.set(nMssv, s);
        mssvLengths.add(nMssv.length);
      }
      if (nClass && !knownClassesMap.has(nClass)) {
        knownClassesMap.set(nClass, s.lop);
      }
      if (nName) {
        if (!byNormName.has(nName)) byNormName.set(nName, []);
        byNormName.get(nName).push(s);
      }
      if (fName) {
        if (!byFoldedName.has(fName)) byFoldedName.set(fName, []);
        byFoldedName.get(fName).push(s);
      }
      if (nName) {
        indexed.push({
          student: s,
          normName: nName,
          foldedName: fName,
          filterName: foldForFilterOnly(s.name),
          normMssv: nMssv,
          normClass: nClass
        });
      }
    }

    return {
      byMssv,
      byNormName,
      byFoldedName,
      knownClassesMap,
      mssvLengths: mssvLengths.size > 0 ? mssvLengths : new Set([8, 9, 10, 11]),
      indexed
    };
  }

  /**
   * Tách các cặp Nhãn: Giá trị trên cùng 1 dòng (ví dụ: "Sinh viên: VŨ TRÍ DŨNG   MSSV: 24800400017").
   */
  function parseLabeledSegments(rawText) {
    const text = String(rawText || "").normalize("NFC");
    const labelRegex =
      /(Sinh\s*viên|Họ\s*(?:và\s*)?tên|Student|Full\s*name|MSSV|Student\s*ID|Mã\s*(?:số\s*)?(?:sinh\s*viên|SV)|Chi\s*hội|Lớp|Class|Đơn\s*vị|Viện|Institute|Faculty|Khoa)\s*[:\-–]?\s*/gi;

    const matches = [];
    let m;
    while ((m = labelRegex.exec(text)) !== null) {
      matches.push({
        label: m[1],
        start: m.index,
        valueStart: m.index + m[0].length
      });
    }

    if (matches.length === 0) return [];

    const segments = [];
    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      const nextStart = i + 1 < matches.length ? matches[i + 1].start : text.length;
      const val = text.slice(cur.valueStart, nextStart).replace(/^[:\-–\s]+|[:\-–\s]+$/g, "").trim();
      const lFold = foldForFilterOnly(cur.label);

      let type = "unknown";
      if (lFold.includes("mssv") || lFold.includes("student id") || lFold.includes("ma so") || lFold === "ma sv") {
        type = "mssv";
      } else if (lFold.includes("sinh vien") || lFold.includes("ho ten") || lFold.includes("ho va ten") || lFold === "student" || lFold === "full name") {
        type = "name";
      } else if (lFold.includes("chi hoi") || lFold.includes("lop") || lFold === "class") {
        type = "class";
      } else if (lFold.includes("don vi") || lFold.includes("vien") || lFold.includes("institute") || lFold.includes("faculty") || lFold === "khoa") {
        type = "unit";
      }

      if (val) segments.push({ type, value: val });
    }
    return segments;
  }

  function extractStructuredFromRegion(ocrData, regionInfo, studentIndex) {
    const lines = Array.isArray(ocrData?.lines) ? ocrData.lines : [];
    const { regionRect, width, height, key, label } = regionInfo;
    const { byMssv, byNormName, byFoldedName, knownClassesMap, mssvLengths } = studentIndex;

    const structuredLines = [];
    const nameCandidates = [];
    const mssvCandidates = [];
    const classCandidates = [];
    const unitCandidates = [];

    let maxLineH = 1;
    for (const l of lines) {
      const h = l.bbox ? Math.max(1, l.bbox.y1 - l.bbox.y0) : 16;
      if (h > maxLineH) maxLineH = h;
    }

    for (const l of lines) {
      const rawText = String(l.text || "").trim();
      if (!rawText) continue;
      const conf = typeof l.confidence === "number" ? l.confidence : 60;
      const bbox = l.bbox || { x0: 0, y0: 0, x1: width, y1: 20 };
      const lineW = Math.max(1, bbox.x1 - bbox.x0);
      const lineH = Math.max(1, bbox.y1 - bbox.y0);

      const globalX = regionRect.x + (((bbox.x0 + bbox.x1) / 2) / Math.max(1, width)) * regionRect.w;
      const globalY = regionRect.y + (((bbox.y0 + bbox.y1) / 2) / Math.max(1, height)) * regionRect.h;

      structuredLines.push({
        regionKey: key,
        regionLabel: label,
        text: rawText,
        confidence: Math.round(conf),
        x0: Math.round(bbox.x0),
        y0: Math.round(bbox.y0),
        x1: Math.round(bbox.x1),
        y1: Math.round(bbox.y1),
        width: Math.round(lineW),
        height: Math.round(lineH),
        globalX,
        globalY
      });

      // 1. Kiểm tra các đoạn có nhãn (hỗ trợ cả "Sinh viên: X   MSSV: Y" trên cùng 1 dòng)
      const labeled = parseLabeledSegments(rawText);
      let lineHasUnitLabel = false;
      for (const seg of labeled) {
        if (seg.type === "unit") {
          lineHasUnitLabel = true;
          unitCandidates.push({ raw: seg.value, confidence: conf, globalX, globalY });
        } else if (seg.type === "name") {
          const cleanN = stripNamePrefixes(seg.value);
          const normN = normalizeName(cleanN);
          const words = normN.split(" ").filter(Boolean);
          if (words.length >= 2 && words.length <= 6 && !isLikelyNonName(cleanN)) {
            nameCandidates.push({
              raw: cleanN,
              normalized: normN,
              folded: foldNameNoAccents(cleanN),
              confidence: conf,
              globalX,
              globalY,
              lineH,
              regionKey: key,
              score: 1.25
            });
          }
        } else if (seg.type === "mssv") {
          const tok = seg.value.split(/\s+/)[0] || seg.value;
          const cleanM = normalizeMSSV(tok);
          if (cleanM.length >= 6) {
            mssvCandidates.push({
              raw: tok,
              normalized: cleanM,
              confidence: conf,
              globalX,
              globalY,
              regionKey: key,
              inDb: byMssv.has(cleanM),
              confusionWarning: hasOcrDigitConfusion(tok),
              labeledBonus: 0.45
            });
          }
        } else if (seg.type === "class") {
          const tok = seg.value.split(/\s+/)[0] || seg.value;
          const cleanC = normalizeClass(tok);
          if (cleanC && !/^\d+$/.test(cleanC)) {
            classCandidates.push({
              raw: tok,
              normalized: cleanC,
              canonical: knownClassesMap.get(cleanC) || cleanC,
              confidence: conf,
              globalX,
              globalY,
              regionKey: key,
              inDb: knownClassesMap.has(cleanC),
              labeledBonus: 0.45
            });
          }
        }
      }

      // 2. Quét token không nhãn cho MSSV & Lớp/Chi hội (trừ khi dòng đó là Đơn vị/Viện)
      const tokens = rawText.split(/[\s,;:|/()]+/).map((t) => t.trim()).filter(Boolean);
      for (const tok of tokens) {
        const cleanM = normalizeMSSV(tok);
        const isDigits = /^\d+$/.test(cleanM);
        const lenOk = mssvLengths.has(cleanM.length) || (isDigits && cleanM.length >= 7 && cleanM.length <= 13);

        if (lenOk && (isDigits || byMssv.has(cleanM))) {
          mssvCandidates.push({
            raw: tok,
            normalized: cleanM,
            confidence: conf,
            globalX,
            globalY,
            regionKey: key,
            inDb: byMssv.has(cleanM),
            confusionWarning: false,
            labeledBonus: 0
          });
        } else if (
          hasOcrDigitConfusion(tok) &&
          tok.length >= 7 &&
          tok.length <= 13 &&
          !knownClassesMap.has(normalizeClass(tok))
        ) {
          mssvCandidates.push({
            raw: tok,
            normalized: cleanM,
            confidence: conf,
            globalX,
            globalY,
            regionKey: key,
            inDb: false,
            confusionWarning: true,
            labeledBonus: 0
          });
        }

        if (!lineHasUnitLabel) {
          const cleanC = normalizeClass(tok);
          if (!cleanC || /^\d+$/.test(cleanC)) continue;
          if (knownClassesMap.has(cleanC)) {
            classCandidates.push({
              raw: tok,
              normalized: cleanC,
              canonical: knownClassesMap.get(cleanC),
              confidence: conf,
              globalX,
              globalY,
              regionKey: key,
              inDb: true,
              labeledBonus: 0
            });
          } else if (/^\d{2}[A-Z]{2,6}\d{1,3}[A-Z0-9]*$/.test(cleanC) && !byMssv.has(cleanC)) {
            classCandidates.push({
              raw: tok,
              normalized: cleanC,
              canonical: cleanC,
              confidence: conf,
              globalX,
              globalY,
              regionKey: key,
              inDb: false,
              labeledBonus: 0
            });
          }
        }
      }

      // 3. Quét Họ tên không nhãn (cũng tách bỏ phần MSSV/Lớp nếu nằm cùng 1 dòng)
      if (!lineHasUnitLabel && labeled.length === 0) {
        const cleanedLineForName = rawText
          .replace(/\b\d{7,13}\b/g, " ")
          .replace(/\b\d{2}[A-Z]{2,6}\d{1,3}[A-Z0-9]*\b/gi, " ")
          .trim();

        const digitCount = (cleanedLineForName.match(/\d/g) || []).length;
        if (digitCount <= 1 && !isLikelyNonName(cleanedLineForName)) {
          const cleanN = stripNamePrefixes(cleanedLineForName);
          const normN = normalizeName(cleanN);
          const foldN = foldNameNoAccents(cleanN);
          const words = normN.split(" ").filter(Boolean);

          if (words.length >= 2 && words.length <= 6) {
            const sizeScore = lineH / maxLineH;
            const centerXScore = Math.max(0, 1 - Math.abs(globalX - 0.5) * 1.9);
            const centerYScore = Math.max(0, 1 - Math.abs(globalY - 0.48) * 1.6);
            const styleScore = isStyledLikeName(cleanN) ? 1 : 0.35;
            const regionBonus = key === "full_image" ? 0 : 0.15;
            const dbBoost = byNormName.has(normN) || byFoldedName.has(foldN) ? 0.45 : 0;

            const score =
              sizeScore * 0.35 +
              centerXScore * 0.20 +
              centerYScore * 0.15 +
              styleScore * 0.10 +
              regionBonus * 0.10 +
              dbBoost;

            nameCandidates.push({
              raw: cleanN,
              normalized: normN,
              folded: foldN,
              confidence: conf,
              globalX,
              globalY,
              lineH,
              regionKey: key,
              score
            });
          }
        }
      }
    }

    return {
      regionKey: key,
      regionLabel: label,
      rawText: String(ocrData?.text || "").trim(),
      structuredLines,
      nameCandidates,
      mssvCandidates,
      classCandidates,
      unitCandidates
    };
  }

  function aggregateRegionResults(regionResults, studentIndex) {
    const { byNormName, byFoldedName } = studentIndex;
    const allNames = [];
    const allMssvs = [];
    const allClasses = [];
    const allUnits = [];
    const allLines = [];
    const regionTexts = {};

    for (const r of regionResults) {
      regionTexts[r.regionKey] = r.rawText;
      allLines.push(...r.structuredLines);
      allNames.push(...r.nameCandidates);
      allMssvs.push(...r.mssvCandidates);
      allClasses.push(...r.classCandidates);
      allUnits.push(...r.unitCandidates);
    }

    const nameMap = new Map();
    for (const n of allNames) {
      const prev = nameMap.get(n.normalized);
      const inDbBonus = byNormName.has(n.normalized) ? 0.55 : (byFoldedName.has(n.folded) ? 0.38 : 0);
      const totalScore = n.score + inDbBonus;
      if (!prev || totalScore > prev.totalScore) {
        nameMap.set(n.normalized, { ...n, totalScore });
      }
    }
    const rankedNames = Array.from(nameMap.values()).sort((a, b) => b.totalScore - a.totalScore);
    const bestName = rankedNames[0] || null;

    const mssvMap = new Map();
    for (const m of allMssvs) {
      const dist = bestName ? Math.hypot(m.globalX - bestName.globalX, m.globalY - bestName.globalY) : 0.3;
      const score = (m.inDb ? 1.0 : 0.2) + (m.labeledBonus || 0) + (m.regionKey !== "full_image" ? 0.25 : 0) - dist * 0.4;
      const prev = mssvMap.get(m.normalized);
      if (!prev || score > prev.score) {
        mssvMap.set(m.normalized, { ...m, score });
      }
    }
    const rankedMssvs = Array.from(mssvMap.values()).sort((a, b) => b.score - a.score);
    const bestMssv = rankedMssvs[0] || null;

    const classMap = new Map();
    for (const c of allClasses) {
      const dist = bestName ? Math.hypot(c.globalX - bestName.globalX, c.globalY - bestName.globalY) : 0.3;
      const score = (c.inDb ? 1.0 : 0.2) + (c.labeledBonus || 0) + (c.regionKey !== "full_image" ? 0.25 : 0) - dist * 0.4;
      const prev = classMap.get(c.normalized);
      if (!prev || score > prev.score) {
        classMap.set(c.normalized, { ...c, score });
      }
    }
    const rankedClasses = Array.from(classMap.values()).sort((a, b) => b.score - a.score);
    const bestClass = rankedClasses[0] || null;
    const bestUnit = allUnits[0] || null;

    return {
      bestName,
      bestMssv,
      bestClass,
      bestUnit,
      rankedNames,
      rankedMssvs,
      rankedClasses,
      allLines,
      regionTexts
    };
  }

  // ============================================================================
  // 4. ĐỐI CHIẾU SUPABASE (HỖ TRỢ TÊN CÓ DẤU & TIẾNG ANH KHÔNG DẤU AN TOÀN)
  // ============================================================================

  function evaluateMatch(agg, studentIndex) {
    const { byMssv, byNormName, byFoldedName, knownClassesMap, indexed } = studentIndex;
    const { bestName, bestMssv, bestClass, rankedNames } = agg;

    const ocrName = bestName ? bestName.normalized : "";
    const ocrFoldedName = bestName ? bestName.folded : "";
    const ocrMssv = bestMssv ? bestMssv.normalized : "";
    const ocrClass = bestClass ? bestClass.normalized : "";

    const fieldCheck = { name: "THIẾU", mssv: "THIẾU", lop: "THIẾU" };

    if (!ocrName && !ocrMssv && !ocrClass) {
      return {
        method: "Không xác định",
        status: "OCR không đọc được thông tin",
        autoEligible: false,
        matchedStudent: null,
        candidates: [],
        fieldCheck,
        conclusion: "KHÔNG ĐỌC ĐƯỢC THÔNG TIN TỪ ẢNH.",
        reason: "OCR không trích xuất được Họ tên, MSSV hoặc Lớp từ vùng giữa giấy chứng nhận."
      };
    }

    if (bestMssv?.confusionWarning) {
      return {
        method: "MSSV nghi ngờ nhầm ký tự (O/0, I/1, S/5)",
        status: "Thông tin mâu thuẫn",
        autoEligible: false,
        matchedStudent: null,
        candidates: (ocrName && byNormName.get(ocrName)) || (ocrFoldedName && byFoldedName.get(ocrFoldedName)) || [],
        fieldCheck: { name: ocrName ? "CHƯA RÕ" : "THIẾU", mssv: "NGHI NGỜ (O/0, I/1, S/5)", lop: ocrClass ? "CHƯA RÕ" : "THIẾU" },
        conclusion: "CẦN KIỂM TRA THỦ CÔNG DO KÝ TỰ MSSV DỄ NHẦM LẪN.",
        reason: `MSSV OCR "${bestMssv.raw}" chứa ký tự dễ nhầm giữa O/0, I/1, S/5 — không tự động sửa.`
      };
    }

    const exactNameMatches = ocrName && byNormName.has(ocrName) ? byNormName.get(ocrName) : [];
    const foldedNameMatches = ocrFoldedName && byFoldedName.has(ocrFoldedName) ? byFoldedName.get(ocrFoldedName) : [];
    const effectiveNameMatches = exactNameMatches.length > 0 ? exactNameMatches : foldedNameMatches;
    const isExactAccentedName = exactNameMatches.length > 0;

    if (ocrClass && !knownClassesMap.has(ocrClass)) {
      return {
        method: "Lớp không tồn tại trong Database",
        status: "Thông tin mâu thuẫn",
        autoEligible: false,
        matchedStudent: null,
        candidates: effectiveNameMatches,
        fieldCheck: {
          name: effectiveNameMatches.length > 0 ? "KHỚP" : (ocrName ? "SAI" : "THIẾU"),
          mssv: ocrMssv ? (byMssv.has(ocrMssv) ? "KHỚP" : "SAI") : "THIẾU",
          lop: "SAI (KHÔNG TỒN TẠI)"
        },
        conclusion: "KHÔNG TỰ ĐỘNG LƯU — LỚP OCR KHÔNG TỒN TẠI TRONG DATABASE.",
        reason: `Lớp/Chi hội OCR "${bestClass.raw}" không có trong danh mục lớp của Supabase.`
      };
    }

    // === TẦNG 1: HỌ TÊN + MSSV ===
    if (ocrMssv) {
      const mssvStu = byMssv.get(ocrMssv) || null;
      if (mssvStu) {
        const stuExact = normalizeName(mssvStu.name) === ocrName;
        const stuFolded = foldNameNoAccents(mssvStu.name) === ocrFoldedName;
        const classMatchMssv = !ocrClass || normalizeClass(mssvStu.lop) === ocrClass;

        if (!stuExact && !stuFolded) {
          const cands = [mssvStu, ...effectiveNameMatches.filter((s) => s.mssv !== mssvStu.mssv)];
          return {
            method: "Họ tên + MSSV (Mâu thuẫn)",
            status: "Thông tin mâu thuẫn",
            autoEligible: false,
            matchedStudent: null,
            candidates: cands,
            fieldCheck: { name: "SAI", mssv: "KHỚP", lop: classMatchMssv ? (ocrClass ? "KHỚP" : "THIẾU") : "SAI" },
            conclusion: "KHÔNG TỰ ĐỘNG LƯU — MSSV ĐÚNG NHƯNG HỌ TÊN KHÔNG KHỚP.",
            reason: `MSSV ${mssvStu.mssv} thuộc về "${mssvStu.name}" nhưng OCR đọc Họ tên là "${ocrName || "(trống)"}".`
          };
        }

        if (!classMatchMssv) {
          return {
            method: "Họ tên + MSSV (Mâu thuẫn Lớp)",
            status: "Thông tin mâu thuẫn",
            autoEligible: false,
            matchedStudent: null,
            candidates: [mssvStu],
            fieldCheck: { name: stuExact ? "KHỚP" : "KHỚP (KHÔNG DẤU)", mssv: "KHỚP", lop: "SAI" },
            conclusion: "KHÔNG TỰ ĐỘNG LƯU — LỚP KHÔNG KHỚP VỚI TÀI KHOẢN.",
            reason: `Họ tên & MSSV khớp "${mssvStu.name}" (${mssvStu.mssv}) nhưng Lớp OCR "${ocrClass}" khác lớp "${mssvStu.lop}".`
          };
        }

        return {
          method: stuExact ? "Họ tên + MSSV" : "Họ tên (EN) + MSSV",
          status: "Khớp Họ tên + MSSV",
          autoEligible: true,
          matchedStudent: mssvStu,
          candidates: [mssvStu],
          fieldCheck: { name: stuExact ? "KHỚP" : "KHỚP (KHÔNG DẤU)", mssv: "KHỚP", lop: ocrClass ? "KHỚP" : "KHÔNG CÓ TRÊN ẢNH" },
          conclusion: "XÁC ĐỊNH ĐÚNG SINH VIÊN (HỌ TÊN + MSSV).",
          reason: ""
        };
      } else {
        return {
          method: "Họ tên + MSSV (MSSV sai)",
          status: "Thông tin mâu thuẫn",
          autoEligible: false,
          matchedStudent: null,
          candidates: effectiveNameMatches,
          fieldCheck: {
            name: effectiveNameMatches.length > 0 ? "KHỚP" : (ocrName ? "SAI" : "THIẾU"),
            mssv: "SAI (KHÔNG TỒN TẠI)",
            lop: ocrClass ? "CHƯA RÕ" : "THIẾU"
          },
          conclusion: "KHÔNG TỰ ĐỘNG LƯU — MSSV OCR KHÔNG TỒN TẠI TRONG SUPABASE.",
          reason: `MSSV OCR "${ocrMssv}" không tìm thấy trong bảng students.`
        };
      }
    }

    // === TẦNG 2: HỌ TÊN + LỚP/CHI HỘI (không có MSSV) ===
    if (!ocrMssv && effectiveNameMatches.length > 0 && ocrClass) {
      const classMatches = effectiveNameMatches.filter((s) => normalizeClass(s.lop) === ocrClass);
      if (classMatches.length === 1) {
        return {
          method: isExactAccentedName ? "Họ tên + Lớp" : "Họ tên (EN) + Lớp",
          status: "Khớp Họ tên + Lớp",
          autoEligible: true,
          matchedStudent: classMatches[0],
          candidates: classMatches,
          fieldCheck: {
            name: isExactAccentedName ? "KHỚP" : "KHỚP (KHÔNG DẤU)",
            mssv: "KHÔNG CÓ TRÊN ẢNH",
            lop: "KHỚP"
          },
          conclusion: "XÁC ĐỊNH ĐÚNG SINH VIÊN (HỌ TÊN + LỚP/CHI HỘI).",
          reason: ""
        };
      }
      if (classMatches.length > 1) {
        return {
          method: "Họ tên + Lớp",
          status: "Trùng họ tên",
          autoEligible: false,
          matchedStudent: null,
          candidates: classMatches,
          fieldCheck: { name: "KHỚP (TRÙNG)", mssv: "THIẾU", lop: "KHỚP (TRÙNG)" },
          conclusion: "TRÙNG NHIỀU SINH VIÊN CÙNG TÊN VÀ LỚP — CẦN XÁC NHẬN THỦ CÔNG.",
          reason: `Có ${classMatches.length} sinh viên trùng cả Họ tên và Lớp ${ocrClass}.`
        };
      }

      return {
        method: "Họ tên + Lớp (Lớp sai)",
        status: "Thông tin mâu thuẫn",
        autoEligible: false,
        matchedStudent: null,
        candidates: effectiveNameMatches,
        fieldCheck: { name: isExactAccentedName ? "KHỚP" : "KHỚP (KHÔNG DẤU)", mssv: "THIẾU", lop: "SAI" },
        conclusion: "KHÔNG TỰ ĐỘNG LƯU — HỌ TÊN ĐÚNG NHƯNG LỚP KHÔNG KHỚP.",
        reason: `Họ tên "${ocrName}" có trong DB nhưng Lớp OCR "${ocrClass}" không trùng với tài khoản.`
      };
    }

    // === TẦNG 3: CHỈ HỌ TÊN (Bắt buộc xác nhận thủ công) ===
    if (effectiveNameMatches.length === 1) {
      return {
        method: isExactAccentedName ? "Chỉ Họ tên" : "Chỉ Họ tên (Không dấu)",
        status: "Chờ xác nhận thủ công",
        autoEligible: false,
        matchedStudent: null,
        candidates: effectiveNameMatches,
        fieldCheck: { name: isExactAccentedName ? "KHỚP" : "KHỚP (KHÔNG DẤU)", mssv: "THIẾU", lop: "THIẾU" },
        conclusion: "CHỈ CÓ HỌ TÊN — BẮT BUỘC QUẢN TRỊ VIÊN XÁC NHẬN THỦ CÔNG.",
        reason: "Không có MSSV hoặc Lớp đi kèm nên không tự động lưu."
      };
    }

    if (effectiveNameMatches.length > 1) {
      return {
        method: isExactAccentedName ? "Chỉ Họ tên" : "Chỉ Họ tên (Không dấu)",
        status: "Trùng họ tên",
        autoEligible: false,
        matchedStudent: null,
        candidates: effectiveNameMatches,
        fieldCheck: { name: "TRÙNG NHIỀU HỒ SƠ", mssv: "THIẾU", lop: "THIẾU" },
        conclusion: `TRÙNG HỌ TÊN (${effectiveNameMatches.length} TÀI KHOẢN) — CẦN CHỌN ĐÚNG SINH VIÊN.`,
        reason: `Tìm thấy ${effectiveNameMatches.length} tài khoản phù hợp với "${ocrName}".`
      };
    }

    // === GỢI Ý GẦN ĐÚNG (KHÔNG TỰ ĐỘNG LƯU) ===
    const scored = [];
    for (const cand of rankedNames.slice(0, 4)) {
      const foldedCand = foldForFilterOnly(cand.raw);
      for (const item of indexed) {
        if (Math.abs(item.filterName.length - foldedCand.length) > 5) continue;
        const sc = similarity(foldedCand, item.filterName);
        if (sc >= 0.78) {
          scored.push({ student: item.student, score: sc });
        }
      }
    }

    if (scored.length > 0) {
      scored.sort((a, b) => b.score - a.score);
      const uniqueCands = [];
      const seen = new Set();
      for (const s of scored) {
        if (!seen.has(s.student.mssv)) {
          seen.add(s.student.mssv);
          uniqueCands.push(s.student);
        }
        if (uniqueCands.length >= 6) break;
      }
      return {
        method: "Gợi ý gần đúng (Thủ công)",
        status: "Chờ xác nhận thủ công",
        autoEligible: false,
        matchedStudent: null,
        candidates: uniqueCands,
        fieldCheck: { name: "GẦN ĐÚNG (CHƯA KHỚP 100%)", mssv: ocrMssv ? "SAI" : "THIẾU", lop: ocrClass ? "CHƯA RÕ" : "THIẾU" },
        conclusion: "TÊN CHƯA KHỚP CHÍNH XÁC — CẦN XÁC NHẬN THỦ CÔNG.",
        reason: "Hệ thống không tự động gán khi tên chỉ gần giống."
      };
    }

    return {
      method: "Không khớp",
      status: "Không tìm thấy sinh viên",
      autoEligible: false,
      matchedStudent: null,
      candidates: [],
      fieldCheck: { name: ocrName ? "SAI" : "THIẾU", mssv: ocrMssv ? "SAI" : "THIẾU", lop: ocrClass ? "SAI" : "THIẾU" },
      conclusion: "KHÔNG TÌM THẤY SINH VIÊN PHÙ HỢP TRONG SUPABASE.",
      reason: "Không tìm thấy hồ sơ nào khớp với thông tin OCR."
    };
  }

  function isDuplicateCert(mssv, file, fileHash, sessionHashes) {
    if (sessionHashes.has(`${mssv}::${fileHash}`)) return true;
    const certsMap = window.SupabaseService.getState().certs || {};
    const existing = certsMap[mssv] || [];
    return existing.some(
      (c) =>
        Number(c.file_size || 0) === Number(file.size) &&
        String(c.name || "").trim().toLowerCase() === String(file.name || "").trim().toLowerCase()
    );
  }

  // ============================================================================
  // 5. GIAO DIỆN QUẢN LÝ UPLOAD HÀNG LOẠT & DEBUG OCR (ADMIN ONLY)
  // ============================================================================

  async function openBatchOcrModal(initialFiles, onBatchDone) {
    const user = window.SupabaseService?.getCurrentUser?.();
    if (!user || user.role !== "admin") {
      alert("Chỉ tài khoản Quản trị viên mới có quyền Upload hàng loạt.");
      return;
    }

    const modal = document.getElementById("app-modal");
    const modalTitle = document.getElementById("modal-title");
    const modalContent = document.getElementById("modal-content");
    if (!modal || !modalTitle || !modalContent) return;

    const students = window.SupabaseService.getState().students || [];
    const studentIndex = buildStudentIndex(students);
    const sessionHashes = new Set();

    const items = []; // Mỗi giấy chứng nhận (sau khi tách vùng) là 1 item độc lập
    let selectedItemId = null;
    let isScanning = false;
    let isPaused = false;
    let isBatchSaving = false;
    let debugMode = false;
    let cancelled = false;
    let worker = null;
    let statusMessage = "Kéo thả hoặc chọn nhiều hình ảnh giấy chứng nhận (JPG, JPEG, PNG) để bắt đầu.";
    let processedCount = 0;

    async function addFilesAndSplit(fileList) {
      const valid = Array.from(fileList || []).filter(
        (f) => f && (ALLOWED_MIMES.has(f.type) || ALLOWED_EXT_REGEX.test(f.name))
      );
      if (valid.length === 0) return 0;

      let addedCerts = 0;
      for (const f of valid) {
        try {
          const fHash = await computeFileHash(f);
          const rawCanvas = await loadOrientedImage(f);
          const parts = detectAndSplitCertificates(rawCanvas);

          for (const part of parts) {
            // Tạo File riêng cho từng giấy đã tách để upload chuẩn xác (nếu chỉ có 1 giấy thì giữ nguyên file gốc)
            let uploadFile = f;
            if (parts.length > 1) {
              const blob = await new Promise((resolve) =>
                part.canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92)
              );
              const base = f.name.replace(/\.[^.]+$/, "");
              uploadFile = new File([blob], `${base}_part${part.partIndex}.jpg`, { type: "image/jpeg" });
            }

            const id = `ocr_${items.length + 1}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            items.push({
              id,
              file: uploadFile,
              partLabel: part.totalParts > 1 ? part.label : "Giấy đơn",
              thumbUrl: part.thumbUrl,
              splitCanvas: part.canvas,
              fileHash: `${fHash}_p${part.partIndex}`,
              skewAngle: 0,
              previews: [],
              agg: null,
              match: null,
              method: "Chờ OCR",
              status: "Chờ OCR",
              selectedMssv: "",
              searchFilter: "",
              uploading: false,
              error: ""
            });
            addedCerts++;
          }
        } catch (err) {
          const id = `ocr_${items.length + 1}_${Date.now()}`;
          items.push({
            id,
            file: f,
            partLabel: "Lỗi đọc ảnh",
            thumbUrl: URL.createObjectURL(f),
            splitCanvas: null,
            fileHash: "",
            skewAngle: 0,
            previews: [],
            agg: null,
            match: null,
            method: "Lỗi đọc ảnh",
            status: "OCR không đọc được thông tin",
            selectedMssv: "",
            searchFilter: "",
            uploading: false,
            error: err.message || "Không mở được ảnh"
          });
          processedCount++;
        }
      }

      if (!selectedItemId && items.length > 0) selectedItemId = items[0].id;
      return addedCerts;
    }

    async function runOcrForSingleItem(item, ocrWorker, full5Regions) {
      if (!item.splitCanvas) throw new Error("Không có dữ liệu ảnh để OCR.");
      const { canvas: deskewedCanvas, skewAngle } = estimateAndDeskew(item.splitCanvas);
      item.skewAngle = skewAngle;

      const regionResults = [];
      const previews = [];

      const primaryPlan = [
        { region: OCR_REGIONS[0], variant: "soft" },
        { region: OCR_REGIONS[1], variant: "sharp" }
      ];

      for (const step of primaryPlan) {
        if (cancelled) return;
        const prep = createRegionVariant(deskewedCanvas, step.region, step.variant);
        previews.push({ label: `${step.region.label} (${step.variant})`, url: prep.previewUrl });
        const res = await ocrWorker.recognize(prep.canvas);
        regionResults.push(
          extractStructuredFromRegion(res?.data, { ...step.region, width: prep.width, height: prep.height }, studentIndex)
        );
      }

      let agg = aggregateRegionResults(regionResults, studentIndex);
      let match = evaluateMatch(agg, studentIndex);

      if (full5Regions || !match.autoEligible) {
        const extraPlan = [
          { region: OCR_REGIONS[2], variant: "soft" },
          { region: OCR_REGIONS[3], variant: "sharp" },
          { region: OCR_REGIONS[4], variant: "soft" }
        ];
        for (const step of extraPlan) {
          if (cancelled) return;
          const prep = createRegionVariant(deskewedCanvas, step.region, step.variant);
          previews.push({ label: `${step.region.label} (${step.variant})`, url: prep.previewUrl });
          const res = await ocrWorker.recognize(prep.canvas);
          regionResults.push(
            extractStructuredFromRegion(res?.data, { ...step.region, width: prep.width, height: prep.height }, studentIndex)
          );
        }
        agg = aggregateRegionResults(regionResults, studentIndex);
        match = evaluateMatch(agg, studentIndex);
      }

      item.previews = previews;
      item.agg = agg;
      item.match = match;
      item.method = match.method;
      item.status = match.status;

      if (match.matchedStudent) {
        item.selectedMssv = match.matchedStudent.mssv;
      } else if (match.candidates && match.candidates.length === 1) {
        item.selectedMssv = match.candidates[0].mssv;
      }

      if (match.autoEligible && match.matchedStudent) {
        if (isDuplicateCert(match.matchedStudent.mssv, item.file, item.fileHash, sessionHashes)) {
          item.status = "Chờ xác nhận thủ công";
          item.error = "Ảnh trùng lặp với giấy chứng nhận đã có trên hồ sơ.";
        } else {
          await uploadWithRetry(item, match.matchedStudent.mssv, 2);
        }
      }
    }

    async function runOcrQueue() {
      if (isScanning) return;
      if (typeof window.Tesseract === "undefined") {
        statusMessage = "❌ Không tải được Tesseract.js. Vui lòng kiểm tra kết nối mạng.";
        renderModal();
        return;
      }

      isScanning = true;
      isPaused = false;
      statusMessage = "Đang khởi tạo Tesseract.js (vie+eng)...";
      renderModal();

      try {
        worker = await window.Tesseract.createWorker("vie+eng", 1, {
          logger: (m) => {
            if (cancelled) return;
            if (m && m.status === "loading language traineddata") {
              statusMessage = `Đang tải dữ liệu ngôn ngữ vie+eng (${Math.round((m.progress || 0) * 100)}%)...`;
              const el = document.getElementById("ocr-status-text");
              if (el) el.textContent = statusMessage;
            }
          }
        });

        while (!cancelled) {
          if (isPaused) {
            statusMessage = "⏸ Đã tạm dừng xử lý OCR. Nhấn Tiếp tục để chạy tiếp.";
            renderModal();
            await new Promise((r) => setTimeout(r, 300));
            continue;
          }

          const nextItem = items.find((i) => i.status === "Chờ OCR");
          if (!nextItem) break;

          statusMessage = `Đang phân tích & OCR giấy ${processedCount + 1}/${items.length} (${nextItem.partLabel})...`;
          renderModal();

          try {
            await runOcrForSingleItem(nextItem, worker, debugMode);
          } catch (err) {
            nextItem.status = "OCR không đọc được thông tin";
            nextItem.method = "Lỗi OCR";
            nextItem.error = err.message || "Lỗi xử lý ảnh";
          }

          processedCount += 1;
          renderModal();
          await new Promise((r) => setTimeout(r, BATCH_YIELD_MS));
        }

        if (!cancelled) {
          statusMessage = "Hoàn tất nhận diện! Kiểm tra bảng kết quả bên dưới.";
        }
      } catch (err) {
        statusMessage = "❌ Lỗi khởi tạo OCR: " + (err.message || err);
      } finally {
        isScanning = false;
        isPaused = false;
        if (worker) {
          try { await worker.terminate(); } catch (e) {}
          worker = null;
        }
        renderModal();
        if (typeof onBatchDone === "function") onBatchDone();
      }
    }

    async function uploadWithRetry(item, targetMssv, maxRetries) {
      item.uploading = true;
      item.error = "";
      let lastErr = null;
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          await window.SupabaseService.uploadCertificates(targetMssv, [item.file]);
          sessionHashes.add(`${targetMssv}::${item.fileHash}`);
          item.uploading = false;
          item.status = "Đã lưu thành công";
          item.selectedMssv = targetMssv;
          return true;
        } catch (err) {
          lastErr = err;
          if (attempt < maxRetries) await new Promise((r) => setTimeout(r, 800));
        }
      }
      item.uploading = false;
      item.status = "Upload thất bại";
      item.error = lastErr ? lastErr.message : "Mất kết nối khi tải ảnh lên.";
      return false;
    }

    function getMatchDisplayHtml(item) {
      const st = item.status;
      if (st === "Đã lưu thành công") {
        return `<span class="badge-status badge-checked">✅ Đã lưu (${escapeHtml(item.method)})</span>`;
      }
      if (st === "Khớp Họ tên + MSSV" || st === "Khớp Họ tên + Lớp") {
        return `<span class="badge-status" style="background:#dbeafe; color:#1d4ed8;">✔ ${escapeHtml(st)}</span>`;
      }
      if (st === "Upload thất bại" || st === "Thông tin mâu thuẫn") {
        return `<span class="badge-status" style="background:var(--danger-bg); color:var(--danger);">⚠️ ${escapeHtml(st)}</span>`;
      }
      if (st === "Chờ xác nhận thủ công" || st === "Trùng họ tên") {
        return `<span class="badge-status" style="background:var(--warning-bg); color:var(--warning);">⏳ ${escapeHtml(st)}</span>`;
      }
      if (st === "Không tìm thấy sinh viên" || st === "OCR không đọc được thông tin") {
        return `<span class="badge-status badge-pending">❌ Không tìm thấy</span>`;
      }
      return `<span class="badge-status badge-pending">${escapeHtml(st)}</span>`;
    }

    function renderDetailPanel(item) {
      if (!item) return "";
      const sq = foldForFilterOnly(item.searchFilter);
      const searchMatches = sq
        ? students
            .filter(
              (s) =>
                foldForFilterOnly(s.name).includes(sq) ||
                normalizeMSSV(s.mssv).includes(normalizeMSSV(item.searchFilter)) ||
                normalizeClass(s.lop).includes(normalizeClass(item.searchFilter))
            )
            .slice(0, 50)
        : item.match?.candidates || [];
      const optionList = searchMatches.length > 0 ? searchMatches : students.slice(0, 50);
      const chosenStu = students.find((s) => s.mssv === item.selectedMssv) || null;

      return `
        <div class="excel-card" style="margin-bottom:0; background:#f8fafc;">
          <div style="font-weight:700; font-size:13.5px; color:var(--excel-green-dark); margin-bottom:8px;">
            🔎 Kiểm tra &amp; Xác nhận tài khoản sinh viên
          </div>
          <div class="ocr-pending-item" style="margin-bottom:0;">
            <div>
              <img id="ocr-detail-img" src="${item.thumbUrl}" alt="Giấy chứng nhận" class="ocr-pending-thumb" title="Nhấn để mở trang xem ảnh lớn" />
              <div style="font-size:11px; color:var(--text-muted); margin-top:4px;">Nhấn ảnh để xem cỡ lớn</div>
            </div>
            <div style="display:flex; flex-direction:column; gap:6px; min-width:0;">
              <div style="font-size:12.5px;">
                <strong>Thông tin trên ảnh:</strong>
                Họ tên: <span style="color:var(--excel-green-dark); font-weight:700;">${escapeHtml(item.agg?.bestName?.raw || "(trống)")}</span> •
                MSSV: <strong>${escapeHtml(item.agg?.bestMssv?.raw || "(trống)")}</strong> •
                Lớp/Chi hội: <strong>${escapeHtml(item.agg?.bestClass?.raw || "(trống)")}</strong>
              </div>
              ${
                item.match?.reason
                  ? `<div style="font-size:12.5px; color:var(--danger); font-weight:600;">⚠️ ${escapeHtml(item.match.reason)}</div>`
                  : ""
              }
              ${
                item.error
                  ? `<div style="font-size:12.5px; color:var(--danger); font-weight:600;">❌ ${escapeHtml(item.error)}</div>`
                  : ""
              }

              <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:2px;">
                <input id="ocr-detail-search" type="text" class="excel-input" value="${escapeHtml(item.searchFilter)}" placeholder="Tìm tài khoản sinh viên (Tên, MSSV, Lớp)..." style="flex:1; min-width:170px; padding:5px 8px; font-size:12.5px;" />
                <select id="ocr-detail-select" class="excel-input" style="flex:1; min-width:220px; padding:5px 8px; font-size:12.5px;">
                  <option value="">-- Chọn tài khoản sinh viên --</option>
                  ${optionList
                    .map(
                      (s) =>
                        `<option value="${escapeHtml(s.mssv)}" ${item.selectedMssv === s.mssv ? "selected" : ""}>${escapeHtml(s.name)} | MSSV: ${escapeHtml(s.mssv)} | Lớp: ${escapeHtml(s.lop || "-")}</option>`
                    )
                    .join("")}
                </select>
              </div>

              ${
                chosenStu
                  ? `<div style="font-size:12.5px; padding:6px 8px; background:#eff6ff; border:1px solid #bfdbfe; border-radius:4px;">
                      <strong>Tài khoản đối chiếu:</strong> ${escapeHtml(chosenStu.name)} — MSSV: <strong>${escapeHtml(chosenStu.mssv)}</strong> — Lớp: <strong>${escapeHtml(chosenStu.lop || "-")}</strong>
                    </div>`
                  : ""
              }

              <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:4px;">
                <button id="btn-ocr-confirm-one" type="button" class="btn-excel btn-excel-primary" style="padding:6px 12px; font-size:12.5px;" ${!chosenStu || item.uploading || item.status === "Đã lưu thành công" ? "disabled" : ""}>
                  ${item.uploading ? "⏳ Đang tải lên..." : "XÁC NHẬN VÀ LƯU GIẤY CHỨNG NHẬN"}
                </button>
                <button id="btn-ocr-defer-one" type="button" class="btn-excel btn-excel-secondary" style="padding:6px 12px; font-size:12.5px;" ${item.uploading ? "disabled" : ""}>
                  Hủy chọn
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    function renderModal() {
      const totalCount = items.length;
      const isNotFoundStatus = (st) =>
        st === "Không tìm thấy sinh viên" || st === "OCR không đọc được thông tin";

      const savedCount = items.filter((i) => i.status === "Đã lưu thành công").length;
      const notFoundCount = items.filter((i) => isNotFoundStatus(i.status)).length;
      const recognizedCount = items.filter(
        (i) => i.agg !== null && i.status !== "Đã lưu thành công" && !isNotFoundStatus(i.status)
      ).length;

      const failedCount = items.filter((i) => i.status === "Upload thất bại").length;
      const readyAutoCount = items.filter(
        (i) => i.match?.autoEligible && i.status !== "Đã lưu thành công" && !i.uploading
      ).length;

      const pct = totalCount > 0 ? Math.round((processedCount / totalCount) * 100) : 0;
      const selectedItem = items.find((i) => i.id === selectedItemId) || items[0] || null;

      modalTitle.textContent = "☁ UPLOAD HÀNG LOẠT GIẤY CHỨNG NHẬN";
      modalContent.innerHTML = `
        <div style="display:flex; flex-direction:column; gap:12px;">
          <div id="ocr-drop-zone" class="ocr-drop-zone">
            <div style="font-weight:700; font-size:14px; color:var(--excel-green-dark);">
              📂 Kéo thả nhiều hình ảnh giấy chứng nhận vào đây hoặc nhấn để chọn tệp
            </div>
            <div style="font-size:12px; color:var(--text-muted); margin-top:4px;">
              Hỗ trợ JPG, JPEG, PNG. Tổng giấy: <strong>${totalCount}</strong>.
            </div>
            <input id="ocr-modal-file-input" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" multiple class="hidden" />
          </div>

          <div class="stats-row" style="margin-bottom:0;">
            <div class="stat-cell"><div class="stat-cell-label">Tổng giấy</div><div class="stat-cell-value">${totalCount}</div></div>
            <div class="stat-cell"><div class="stat-cell-label">Đã lưu</div><div class="stat-cell-value" style="color:var(--excel-green);">${savedCount}</div></div>
            <div class="stat-cell"><div class="stat-cell-label">Nhận diện</div><div class="stat-cell-value" style="color:var(--warning);">${recognizedCount}</div></div>
            <div class="stat-cell"><div class="stat-cell-label">Không tìm thấy</div><div class="stat-cell-value" style="color:var(--danger);">${notFoundCount}</div></div>
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; font-size:12.5px; font-weight:600;">
              <span id="ocr-status-text">${escapeHtml(statusMessage)}</span>
              <span>${processedCount}/${totalCount} (${pct}%)</span>
            </div>
            <div class="ocr-progress-bar-wrap">
              <div class="ocr-progress-bar-fill" style="width:${pct}%;"></div>
            </div>
            <div class="toolbar-row" style="margin-top:6px;">
              <button id="btn-ocr-start" type="button" class="btn-excel btn-excel-primary" style="padding:6px 10px; font-size:12px;" ${isScanning || items.every((i) => i.status !== "Chờ OCR") ? "disabled" : ""}>
                ▶ Bắt đầu
              </button>
              <button id="btn-ocr-pause" type="button" class="btn-excel btn-excel-secondary" style="padding:6px 10px; font-size:12px;" ${!isScanning ? "disabled" : ""}>
                ${isPaused ? "▶ Tiếp tục" : "⏸ Tạm dừng"}
              </button>
              <button id="btn-ocr-save-eligible" type="button" class="btn-excel btn-excel-primary" style="padding:6px 10px; font-size:12px;" ${isBatchSaving || readyAutoCount === 0 ? "disabled" : ""}>
                ✅ Lưu hàng loạt (${readyAutoCount})
              </button>
              <button id="btn-ocr-retry-failed" type="button" class="btn-excel btn-excel-warning" style="padding:6px 10px; font-size:12px;" ${isBatchSaving || failedCount === 0 ? "disabled" : ""}>
                🔄 Thử lại thất bại (${failedCount})
              </button>
            </div>
          </div>

          <div class="bulk-table-scroll" style="max-height:250px;">
            <table class="excel-table">
              <thead>
                <tr class="col-headers">
                  <th style="width:46px; text-align:center;">STT</th>
                  <th style="width:82px; text-align:center;">Hình ảnh</th>
                  <th>Họ tên</th>
                  <th>MSSV</th>
                  <th>Lớp/Chi hội</th>
                  <th>Đối chiếu</th>
                </tr>
              </thead>
              <tbody>
                ${
                  items.length === 0
                    ? `<tr><td colspan="6" style="text-align:center; padding:18px; color:var(--text-muted);">Chưa có hình ảnh nào được chọn.</td></tr>`
                    : items
                        .map(
                          (it, idx) => `
                        <tr class="ocr-result-row ${selectedItem && selectedItem.id === it.id ? "ocr-row-selected" : ""}" data-id="${escapeHtml(it.id)}" style="cursor:pointer;">
                          <td class="row-num-cell">${idx + 1}</td>
                          <td style="text-align:center;">
                            <img src="${it.thumbUrl}" alt="Giấy chứng nhận ${idx + 1}" class="ocr-table-thumb" data-url="${it.thumbUrl}" title="Nhấn để mở xem ảnh kích thước lớn" />
                          </td>
                          <td>${escapeHtml(it.agg?.bestName?.raw || "-")}</td>
                          <td><strong>${escapeHtml(it.agg?.bestMssv?.raw || "-")}</strong></td>
                          <td>${escapeHtml(it.agg?.bestClass?.raw || "-")}</td>
                          <td>${getMatchDisplayHtml(it)}</td>
                        </tr>
                      `
                        )
                        .join("")
                }
              </tbody>
            </table>
          </div>

          ${renderDetailPanel(selectedItem)}
        </div>
      `;

      bindEvents(selectedItem);
    }

    function bindEvents(selectedItem) {
      const dropZone = document.getElementById("ocr-drop-zone");
      const fileInp = document.getElementById("ocr-modal-file-input");

      if (dropZone && fileInp) {
        dropZone.addEventListener("click", () => fileInp.click());
        dropZone.addEventListener("dragover", (e) => {
          e.preventDefault();
          dropZone.classList.add("dragover");
        });
        dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
        dropZone.addEventListener("drop", async (e) => {
          e.preventDefault();
          dropZone.classList.remove("dragover");
          if ((await addFilesAndSplit(e.dataTransfer?.files)) > 0) {
            renderModal();
            runOcrQueue();
          }
        });
        fileInp.addEventListener("change", async (e) => {
          const files = e.target.files;
          const added = await addFilesAndSplit(files);
          e.target.value = "";
          if (added > 0) {
            renderModal();
            runOcrQueue();
          }
        });
      }

      document.getElementById("btn-ocr-start")?.addEventListener("click", () => runOcrQueue());
      document.getElementById("btn-ocr-pause")?.addEventListener("click", () => {
        isPaused = !isPaused;
        renderModal();
      });
      document.getElementById("btn-ocr-toggle-debug")?.addEventListener("click", () => {
        debugMode = !debugMode;
        renderModal();
      });

      document.getElementById("btn-ocr-save-eligible")?.addEventListener("click", async () => {
        isBatchSaving = true;
        renderModal();
        const eligible = items.filter((i) => i.match?.autoEligible && i.status !== "Đã lưu thành công");
        for (const it of eligible) {
          if (cancelled) break;
          await uploadWithRetry(it, it.match.matchedStudent.mssv, 2);
          renderModal();
        }
        isBatchSaving = false;
        renderModal();
        if (typeof onBatchDone === "function") onBatchDone();
      });

      document.getElementById("btn-ocr-retry-failed")?.addEventListener("click", async () => {
        isBatchSaving = true;
        renderModal();
        const failed = items.filter((i) => i.status === "Upload thất bại" && i.selectedMssv);
        for (const it of failed) {
          if (cancelled) break;
          await uploadWithRetry(it, it.selectedMssv, 2);
          renderModal();
        }
        isBatchSaving = false;
        renderModal();
        if (typeof onBatchDone === "function") onBatchDone();
      });

      modalContent.querySelectorAll(".ocr-table-thumb").forEach((imgEl) => {
        imgEl.addEventListener("click", (e) => {
          e.stopPropagation();
          const url = imgEl.dataset.url;
          if (url) window.open(url, "_blank", "noopener,noreferrer");
        });
      });

      modalContent.querySelectorAll(".ocr-result-row").forEach((row) => {
        row.addEventListener("click", () => {
          selectedItemId = row.dataset.id;
          renderModal();
        });
      });

      if (selectedItem) {
        document.getElementById("ocr-detail-img")?.addEventListener("click", () => {
          window.open(selectedItem.thumbUrl, "_blank", "noopener,noreferrer");
        });

        document.getElementById("ocr-detail-search")?.addEventListener("input", (e) => {
          selectedItem.searchFilter = e.target.value;
          const sq = foldForFilterOnly(selectedItem.searchFilter);
          if (sq) {
            const first = students.find(
              (s) =>
                foldForFilterOnly(s.name).includes(sq) ||
                normalizeMSSV(s.mssv).includes(normalizeMSSV(selectedItem.searchFilter)) ||
                normalizeClass(s.lop).includes(normalizeClass(selectedItem.searchFilter))
            );
            if (first) selectedItem.selectedMssv = first.mssv;
          }
          renderModal();
          const reInp = document.getElementById("ocr-detail-search");
          if (reInp) {
            reInp.focus();
            reInp.setSelectionRange(reInp.value.length, reInp.value.length);
          }
        });

        document.getElementById("ocr-detail-select")?.addEventListener("change", (e) => {
          selectedItem.selectedMssv = e.target.value;
          renderModal();
        });

        document.getElementById("btn-ocr-confirm-one")?.addEventListener("click", async () => {
          if (!selectedItem.selectedMssv) return;
          if (!selectedItem.fileHash) selectedItem.fileHash = await computeFileHash(selectedItem.file);
          if (isDuplicateCert(selectedItem.selectedMssv, selectedItem.file, selectedItem.fileHash, sessionHashes)) {
            selectedItem.error = "Ảnh này đã tồn tại trên hồ sơ sinh viên đã chọn.";
            renderModal();
            return;
          }
          await uploadWithRetry(selectedItem, selectedItem.selectedMssv, 2);
          renderModal();
          if (typeof onBatchDone === "function") onBatchDone();
        });

        document.getElementById("btn-ocr-defer-one")?.addEventListener("click", () => {
          selectedItem.selectedMssv = "";
          selectedItem.status = "Chờ xác nhận thủ công";
          selectedItem.error = "";
          renderModal();
        });
      }
    }

    const closeBtn = document.getElementById("modal-close");
    const onCloseCleanup = () => {
      cancelled = true;
      if (worker) {
        try { worker.terminate(); } catch (e) {}
        worker = null;
      }
      closeBtn?.removeEventListener("click", onCloseCleanup);
    };
    closeBtn?.addEventListener("click", onCloseCleanup);

    modal.classList.remove("hidden");
    if (initialFiles && initialFiles.length > 0) {
      await addFilesAndSplit(initialFiles);
    }
    renderModal();
    if (items.length > 0) runOcrQueue();
  }

  window.OcrBatchUpload = {
    openBatchOcrModal,
    normalizeName,
    normalizeMSSV,
    normalizeClass,
    detectAndSplitCertificates,
    parseLabeledSegments
  };
})();
