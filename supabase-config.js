/**
 * CẤU HÌNH SUPABASE CHO DIEMDANHTKT
 * ---------------------------------------------------------------------------
 * Lưu ý bảo mật:
 * - CHỈ điền SUPABASE_URL và SUPABASE_ANON_KEY (public anon key).
 * - TUYỆT ĐỐI KHÔNG đưa service_role key hoặc mật khẩu admin vào file này!
 * - File này an toàn để deploy lên GitHub Pages cùng mã nguồn tĩnh.
 */
(function () {
  "use strict";

  const DEFAULT_CONFIG = {
    // Thay bằng Project URL và Anon Key trong Supabase Dashboard -> Project Settings -> API
    SUPABASE_URL: "https://YOUR_PROJECT_ID.supabase.co",
    SUPABASE_ANON_KEY: "YOUR_SUPABASE_ANON_KEY",

    // Email của tài khoản Quản trị viên duy nhất đã tạo trong Supabase Auth
    ADMIN_EMAIL: "admin@diemdanh.tkt",
    ADMIN_DISPLAY_NAME: "Phan Văn Thiệt",
    // Các tên đăng nhập hợp lệ ở ô "Họ và tên" để ánh xạ sang ADMIN_EMAIL
    ADMIN_ALIASES: ["PhanVanThiet", "Phan Văn Thiệt", "admin@diemdanh.tkt"],

    // Tên miền nội bộ dùng để ánh xạ MSSV -> Email Supabase Auth (<mssv>@student.diemdanh.tkt)
    STUDENT_EMAIL_DOMAIN: "student.diemdanh.tkt",

    // Tên Storage Bucket lưu giấy chứng nhận (Private)
    CERT_BUCKET: "certificates",
    MAX_CERT_SIZE_BYTES: 5 * 1024 * 1024, // 5MB
    ALLOWED_CERT_MIME_TYPES: ["image/jpeg", "image/png", "image/webp", "image/gif"]
  };

  // Cho phép ghi đè cấu hình tạm thời qua localStorage (hữu ích khi kiểm thử nhiều môi trường)
  let overrides = {};
  try {
    const saved = localStorage.getItem("dd_supabase_config_override_v1");
    if (saved) overrides = JSON.parse(saved);
  } catch (e) {
    overrides = {};
  }

  window.DIEMDANH_SUPABASE_CONFIG = Object.assign({}, DEFAULT_CONFIG, overrides);

  window.isSupabaseConfigured = function () {
    const cfg = window.DIEMDANH_SUPABASE_CONFIG;
    return (
      Boolean(cfg.SUPABASE_URL) &&
      Boolean(cfg.SUPABASE_ANON_KEY) &&
      !cfg.SUPABASE_URL.includes("YOUR_PROJECT_ID") &&
      !cfg.SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_ANON_KEY")
    );
  };
})();
