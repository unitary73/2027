import { db, nowIso } from './db.js';
import { sha256 } from './crypto.js';

export function clientIp(req) {
  return req?.ip || req?.socket?.remoteAddress || null;
}

function lineHash(r, prevHash) {
  return sha256(JSON.stringify([r.document_id, r.at, r.actor, r.action, r.detail, r.ip, r.user_agent, prevHash]));
}

export function audit(documentId, actor, action, detail, req) {
  const prev = db.prepare('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1').get();
  const row = {
    document_id: documentId,
    at: nowIso(),
    actor,
    action,
    detail: detail ? JSON.stringify(detail) : null,
    ip: req ? clientIp(req) : null,
    user_agent: req ? String(req.get('user-agent') || '').slice(0, 300) : null,
  };
  const prevHash = prev?.hash || 'GENESIS';
  db.prepare(`INSERT INTO audit_logs (document_id, at, actor, action, detail, ip, user_agent, prev_hash, hash)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(row.document_id, row.at, row.actor, row.action, row.detail, row.ip, row.user_agent,
      prevHash, lineHash(row, prevHash));
}

// 처음부터 끝까지 해시 사슬을 다시 계산해 본다
export function verifyChain() {
  let prevHash = 'GENESIS';
  let count = 0;
  for (const r of db.prepare('SELECT * FROM audit_logs ORDER BY id').all()) {
    if (r.prev_hash !== prevHash || r.hash !== lineHash(r, prevHash)) return { ok: false, brokenAt: r.id, count };
    prevHash = r.hash;
    count++;
  }
  return { ok: true, count };
}

export function auditFor(documentId) {
  return db.prepare('SELECT id, at, actor, action, detail, ip, user_agent, hash FROM audit_logs WHERE document_id = ? ORDER BY id')
    .all(documentId)
    .map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }));
}
