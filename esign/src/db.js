import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(path.join(config.dataDir, 'files'), { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, 'esign.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  message TEXT,
  owner_id INTEGER NOT NULL REFERENCES admins(id),
  status TEXT NOT NULL DEFAULT 'draft',        -- draft, sent, completed, declined, canceled, expired
  order_mode TEXT NOT NULL DEFAULT 'parallel', -- parallel, sequential
  deadline TEXT,
  original_file TEXT NOT NULL,
  original_hash TEXT NOT NULL,
  page_count INTEGER NOT NULL,
  final_file TEXT,
  final_hash TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS signers (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  ord INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',      -- waiting, pending, signed, declined
  token_hash TEXT UNIQUE,
  otp_hash TEXT,
  otp_expires TEXT,
  otp_attempts INTEGER NOT NULL DEFAULT 0,
  otp_sent_at TEXT,
  otp_send_count INTEGER NOT NULL DEFAULT 0,
  session_hash TEXT,
  session_expires TEXT,
  verified_at TEXT,
  signed_at TEXT,
  decline_reason TEXT,
  signature_file TEXT,
  ip TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS fields (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  signer_id TEXT NOT NULL REFERENCES signers(id) ON DELETE CASCADE,
  type TEXT NOT NULL,                          -- signature, name, date, text
  page INTEGER NOT NULL,                       -- 0부터
  x REAL NOT NULL, y REAL NOT NULL,            -- 페이지 왼쪽 위 기준 비율(0~1)
  w REAL NOT NULL, h REAL NOT NULL,
  value TEXT
);

-- 감사 기록: 한 줄마다 앞 줄의 해시를 이어 붙여, 고치면 드러나게 한다
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  user_agent TEXT,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_doc ON audit_logs(document_id);
CREATE INDEX IF NOT EXISTS idx_doc_final_hash ON documents(final_hash);
CREATE INDEX IF NOT EXISTS idx_doc_original_hash ON documents(original_hash);

-- 감사 기록은 덧붙이기만 허용한다
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
`);

export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const nowIso = () => new Date().toISOString();
