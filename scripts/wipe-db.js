/*
 * Xóa TOÀN BỘ tài khoản và audit log trong database.
 * Dùng khi: muốn reset demo về trạng thái sạch để trình diễn lại.
 *
 * Sử dụng:
 *   node scripts/wipe-db.js          # in ra số dòng sẽ xóa, yêu cầu xác nhận --yes
 *   node scripts/wipe-db.js --yes    # xóa luôn không hỏi
 *
 * Lệnh ngắn hơn nếu không cần giữ schema:
 *   rm -f server/db/face-auth.sqlite*
 *   (lần khởi động server kế tiếp database.js sẽ tự tạo lại schema rỗng)
 */
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, '..', 'server', 'db', 'face-auth.sqlite');

if (!fs.existsSync(DB_PATH)) {
  console.log('[i] Database chưa tồn tại - không có gì để xóa.');
  process.exit(0);
}

const db = new Database(DB_PATH);
const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const auditCount = db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;

if (userCount === 0 && auditCount === 0) {
  console.log('[i] Database đã trống - không có gì để xóa.');
  process.exit(0);
}

const confirmed = process.argv.includes('--yes') || process.argv.includes('-y');

console.log(`[!] Sẽ xóa ${userCount} tài khoản và ${auditCount} dòng audit log.`);

if (!confirmed) {
  console.log('[?] Để xác nhận, chạy lại lệnh kèm --yes:');
  console.log('    node scripts/wipe-db.js --yes');
  process.exit(1);
}

const tx = db.transaction(() => {
  db.prepare('DELETE FROM users').run();
  db.prepare('DELETE FROM audit_log').run();
  // Reset auto-increment để ID quay về 1
  db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('users','audit_log')").run();
});
tx();

console.log('[ok] Đã xóa toàn bộ. Database giờ ở trạng thái sạch.');
console.log('[i] User đầu tiên đăng ký lại sẽ tự động được gán role admin.');
