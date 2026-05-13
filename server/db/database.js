/*
 * SQLite database (better-sqlite3, sync API).
 * Tables:
 *   users     - user accounts + encrypted face embedding
 *   audit_log - moi su kien xac thuc deu duoc ghi nhan (CIA - Integrity)
 *   sessions  - phien dang nhap (cap thep ngoai JWT de co the revoke)
 */
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');

const DB_DIR = path.join(__dirname);
if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });

const db = new Database(path.join(DB_DIR, 'face-auth.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT UNIQUE NOT NULL,
  full_name       TEXT,
  password_hash   TEXT NOT NULL,
  embedding_enc   TEXT NOT NULL,        -- AES-256-GCM ciphertext (base64)
  embedding_count INTEGER DEFAULT 1,    -- so mau khuon mat da gop trung binh
  role            TEXT NOT NULL DEFAULT 'user',
  created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at   TEXT,
  failed_count    INTEGER NOT NULL DEFAULT 0,
  locked_until    TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,
  username    TEXT,
  action      TEXT NOT NULL,            -- register | login_attempt | login_success | login_fail | spoof_blocked | logout
  success     INTEGER NOT NULL,
  detail      TEXT,                     -- JSON: {distance, livenessScore, reason, ...}
  ip          TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(created_at);
`);

const stmts = {
  insertUser: db.prepare(`
    INSERT INTO users (username, full_name, password_hash, embedding_enc, embedding_count, role)
    VALUES (?, ?, ?, ?, ?, ?)
  `),
  findUser: db.prepare('SELECT * FROM users WHERE username = ?'),
  findUserById: db.prepare('SELECT * FROM users WHERE id = ?'),
  listUsers: db.prepare(`
    SELECT id, username, full_name, role, created_at, last_login_at, failed_count, locked_until
    FROM users ORDER BY id
  `),
  updateLastLogin: db.prepare('UPDATE users SET last_login_at = CURRENT_TIMESTAMP, failed_count = 0, locked_until = NULL WHERE id = ?'),
  incFail: db.prepare('UPDATE users SET failed_count = failed_count + 1 WHERE id = ?'),
  setLockUntil: db.prepare('UPDATE users SET locked_until = ? WHERE id = ?'),
  unlockUser: db.prepare('UPDATE users SET failed_count = 0, locked_until = NULL WHERE id = ?'),
  updateFullName: db.prepare('UPDATE users SET full_name = ? WHERE id = ?'),
  updatePassword: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
  updateRole: db.prepare('UPDATE users SET role = ? WHERE id = ?'),
  deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
  countAdmins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"),
  insertAudit: db.prepare(`
    INSERT INTO audit_log (user_id, username, action, success, detail, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `),
  recentAudit: db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?'),
  countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
  countByAction: db.prepare('SELECT action, COUNT(*) AS n FROM audit_log GROUP BY action'),
  countActionLast24h: db.prepare(`
    SELECT action, COUNT(*) AS n FROM audit_log
    WHERE created_at >= datetime('now', '-1 day')
    GROUP BY action
  `),
  recentDistance: db.prepare(`
    SELECT detail FROM audit_log
    WHERE action = 'login_success' AND detail IS NOT NULL
    ORDER BY id DESC LIMIT 50
  `)
};

function logAudit({ userId = null, username = null, action, success, detail = null, ip = null, ua = null }) {
  try {
    stmts.insertAudit.run(
      userId,
      username,
      action,
      success ? 1 : 0,
      detail ? JSON.stringify(detail) : null,
      ip,
      ua
    );
  } catch (e) {
    // Khong de loi ghi audit lam crash request - log ra console
    console.error('[audit]', e.message);
  }
}

module.exports = { db, stmts, logAudit };
