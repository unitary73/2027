import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import express from 'express';
import multer from 'multer';
import { config, secureCookies } from './config.js';
import { db, tx, nowIso } from './db.js';
import { sha256, randomToken, newId, otpCode, verifyPassword, safeEqual } from './crypto.js';
import { saveFile, readFile, removeFile } from './storage.js';
import { audit, auditFor, verifyChain } from './audit.js';
import { sendMail } from './mailer.js';
import { inspectPdf, buildFinalPdf, UserError, kst, kstDate } from './pdf.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');
const pdfjsDir = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'build');

const SESSION_HOURS = 12;
const OTP_MINUTES = 10;
const SIGN_SESSION_MINUTES = 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELD_TYPES = new Set(['signature', 'name', 'date', 'text']);

// ───────── 작은 도우미 ─────────
const addMinutes = (m) => new Date(Date.now() + m * 60_000).toISOString();
const isPast = (iso) => iso && new Date(iso).getTime() < Date.now();
const maskEmail = (e) => e.replace(/^(.{1,2})[^@]*(@.*)$/, (_, a, b) => `${a}***${b}`);
const maskName = (n) => (n.length <= 1 ? n : n[0] + '*'.repeat(n.length - 2) + (n.length > 2 ? n.at(-1) : '*'));

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const b = buckets.get(key)?.filter((t) => now - t < windowMs) || [];
  if (b.length >= max) { buckets.set(key, b); return false; }
  b.push(now); buckets.set(key, b);
  return true;
}

const wrapAsync = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function expireOverdue() {
  const rows = db.prepare("SELECT id FROM documents WHERE status = 'sent' AND deadline IS NOT NULL AND deadline < ?").all(nowIso());
  for (const r of rows) {
    db.prepare("UPDATE documents SET status = 'expired' WHERE id = ?").run(r.id);
    audit(r.id, 'system', 'expired');
  }
}

function deadlineFromDate(d) {
  if (!d) return addMinutes(config.defaultDeadlineDays * 24 * 60);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new UserError('마감일 형식이 올바르지 않습니다.');
  return new Date(`${d}T23:59:59+09:00`).toISOString();
}

// ───────── 메일 ─────────
async function sendInvite(doc, signer, token, resent = false) {
  const owner = db.prepare('SELECT name, email FROM admins WHERE id = ?').get(doc.owner_id);
  await sendMail({
    to: signer.email,
    subject: `[${config.orgName}] ${resent ? '(재발송) ' : ''}서명 요청: ${doc.title}`,
    text: [
      `${signer.name}님, 안녕하세요.`,
      '',
      `${owner.name}님이 아래 문서에 전자서명을 요청했습니다.`,
      '',
      `문서: ${doc.title}`,
      doc.message ? `요청 내용: ${doc.message}` : null,
      `마감: ${kst(doc.deadline)}`,
      '',
      '아래 링크를 눌러 이메일 인증 후 서명해 주세요. 이 링크는 본인만 사용해야 합니다.',
      `${config.baseUrl}/s/${token}`,
      '',
      `문의: ${owner.name} (${owner.email})`,
    ].filter((l) => l !== null).join('\n'),
  });
}

async function activateSigner(doc, signer, req, resent = false) {
  const token = randomToken();
  db.prepare(`UPDATE signers SET status = 'pending', token_hash = ?, session_hash = NULL, session_expires = NULL,
              otp_hash = NULL, otp_attempts = 0, otp_send_count = 0 WHERE id = ?`).run(sha256(token), signer.id);
  await sendInvite(doc, signer, token, resent);
  audit(doc.id, 'system', resent ? 'link_resent' : 'invite_sent', { signer: signer.name, email: signer.email }, req);
}

async function finalizeDocument(docId) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  const owner = db.prepare('SELECT name, email FROM admins WHERE id = ?').get(doc.owner_id);
  const signers = db.prepare('SELECT * FROM signers WHERE document_id = ? ORDER BY ord, rowid').all(docId);
  const fields = db.prepare('SELECT * FROM fields WHERE document_id = ?').all(docId);
  const signatures = {};
  for (const s of signers) if (s.signature_file) signatures[s.id] = readFile(s.signature_file);

  const completedAt = doc.completed_at || nowIso();
  if (!doc.completed_at) {
    db.prepare('UPDATE documents SET completed_at = ? WHERE id = ?').run(completedAt, docId);
    audit(docId, 'system', 'completed');
  }
  const finalPdf = await buildFinalPdf({
    doc: { ...doc, completed_at: completedAt }, owner, original: readFile(doc.original_file),
    signers, fields, signatures, events: auditFor(docId),
  });
  const finalHash = sha256(finalPdf);
  const fileId = saveFile(finalPdf);
  db.prepare("UPDATE documents SET status = 'completed', final_file = ?, final_hash = ? WHERE id = ?")
    .run(fileId, finalHash, docId);

  const filename = `${doc.title.replace(/[\\/:*?"<>|]/g, '_')}_서명완료.pdf`;
  const recipients = [...new Set([owner.email, ...signers.map((s) => s.email)])];
  for (const to of recipients) {
    await sendMail({
      to,
      subject: `[${config.orgName}] 서명 완료: ${doc.title}`,
      text: [
        `"${doc.title}" 문서의 모든 서명이 끝났습니다.`,
        '',
        '완료된 문서를 첨부합니다. 마지막 쪽에 감사추적인증서가 들어 있습니다.',
        `완료본 SHA-256: ${finalHash}`,
        `진위 확인: ${config.baseUrl}/verify`,
      ].join('\n'),
      attachments: [{ filename, content: finalPdf, contentType: 'application/pdf' }],
    });
  }
}

// ───────── 앱 ─────────
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
        + "script-src 'self'; worker-src 'self' blob:; font-src 'self' data:; connect-src 'self'; "
        + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    });
    if (secureCookies) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.use(express.json({ limit: '2mb' }));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

  // ── 화면 ──
  const page = (file) => (req, res) => res.sendFile(path.join(publicDir, file));
  app.get('/', (req, res) => res.redirect('/admin'));
  app.get('/login', page('login.html'));
  app.get('/admin', page('admin.html'));
  app.get('/s/:token', page('sign.html'));
  app.get('/verify', page('verify.html'));
  app.use('/static', express.static(publicDir, { index: false }));
  app.use('/vendor/pdfjs', express.static(pdfjsDir, {
    index: false,
    setHeaders: (res, p) => { if (p.endsWith('.mjs')) res.type('text/javascript'); },
  }));

  // ── 관리자 인증 ──
  function requireAdmin(req, res, next) {
    const sid = parseCookies(req).sid;
    const row = sid && db.prepare(`SELECT a.id, a.email, a.name FROM sessions s JOIN admins a ON a.id = s.admin_id
                                   WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(sid), nowIso());
    if (!row) return res.status(401).json({ error: '로그인이 필요합니다.' });
    if (req.method !== 'GET' && req.get('x-requested-with') !== 'esign') {
      return res.status(403).json({ error: '잘못된 요청입니다.' });
    }
    req.admin = row;
    next();
  }

  app.post('/api/admin/login', (req, res) => {
    if (req.get('x-requested-with') !== 'esign') return res.status(403).json({ error: '잘못된 요청입니다.' });
    if (!rateLimit(`login:${req.ip}`, 10, 15 * 60_000)) return res.status(429).json({ error: '시도가 너무 많습니다. 15분 뒤 다시 해 주세요.' });
    const { email, password } = req.body || {};
    const admin = db.prepare('SELECT * FROM admins WHERE email = ?').get(String(email || '').trim().toLowerCase());
    if (!admin || !verifyPassword(String(password || ''), admin.pw_hash)) {
      return res.status(401).json({ error: '이메일 또는 비밀번호가 맞지 않습니다.' });
    }
    const sid = randomToken();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
    db.prepare('INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(sid), admin.id, addMinutes(SESSION_HOURS * 60));
    res.cookie('sid', sid, { httpOnly: true, sameSite: 'strict', secure: secureCookies, maxAge: SESSION_HOURS * 3600_000, path: '/' });
    audit(null, `admin:${admin.id}`, 'login', null, req);
    res.json({ ok: true });
  });

  app.post('/api/admin/logout', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(parseCookies(req).sid));
    res.clearCookie('sid', { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ...req.admin, orgName: config.orgName }));

  app.get('/api/admin/documents', requireAdmin, (req, res) => {
    expireOverdue();
    const docs = db.prepare(`SELECT d.id, d.title, d.status, d.created_at, d.sent_at, d.completed_at, d.deadline,
        (SELECT COUNT(*) FROM signers s WHERE s.document_id = d.id) AS signer_count,
        (SELECT COUNT(*) FROM signers s WHERE s.document_id = d.id AND s.status = 'signed') AS signed_count,
        a.name AS owner_name
      FROM documents d JOIN admins a ON a.id = d.owner_id ORDER BY d.created_at DESC`).all();
    res.json(docs);
  });

  app.post('/api/admin/documents', requireAdmin, upload.single('file'), wrapAsync(async (req, res) => {
    if (!req.file) throw new UserError('PDF 파일을 골라 주세요.');
    const { pageCount } = await inspectPdf(req.file.buffer);
    const id = newId();
    const title = String(req.body.title || req.file.originalname.replace(/\.pdf$/i, '')).trim().slice(0, 200) || '제목 없음';
    const fileId = saveFile(req.file.buffer);
    db.prepare(`INSERT INTO documents (id, title, owner_id, original_file, original_hash, page_count, created_at, deadline)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, title, req.admin.id, fileId, sha256(req.file.buffer), pageCount, nowIso(), deadlineFromDate(null));
    audit(id, `admin:${req.admin.id}`, 'created', { title, pages: pageCount }, req);
    res.json({ id });
  }));

  function loadDoc(id) {
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(String(id));
    if (!doc) throw Object.assign(new UserError('문서를 찾을 수 없습니다.'), { status: 404 });
    return doc;
  }

  app.get('/api/admin/documents/:id', requireAdmin, (req, res) => {
    expireOverdue();
    const doc = loadDoc(req.params.id);
    const signers = db.prepare(`SELECT id, name, email, ord, status, verified_at, signed_at, decline_reason, ip
                                FROM signers WHERE document_id = ? ORDER BY ord, rowid`).all(doc.id);
    const fields = db.prepare('SELECT id, signer_id, type, page, x, y, w, h, value FROM fields WHERE document_id = ?').all(doc.id);
    const owner = db.prepare('SELECT name, email FROM admins WHERE id = ?').get(doc.owner_id);
    const { original_file, final_file, ...pub } = doc;
    res.json({ ...pub, hasFinal: !!final_file, owner, signers, fields, audit: auditFor(doc.id) });
  });

  app.get('/api/admin/documents/:id/original.pdf', requireAdmin, (req, res) => {
    const doc = loadDoc(req.params.id);
    res.set('Cache-Control', 'no-store').type('application/pdf').send(readFile(doc.original_file));
  });

  app.get('/api/admin/documents/:id/final.pdf', requireAdmin, (req, res) => {
    const doc = loadDoc(req.params.id);
    if (!doc.final_file) throw new UserError('완료본이 아직 없습니다.');
    const name = encodeURIComponent(`${doc.title}_서명완료.pdf`);
    res.set({ 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename*=UTF-8''${name}` })
      .type('application/pdf').send(readFile(doc.final_file));
  });

  // 초안 저장: 서명자와 서명 칸을 통째로 바꾼다
  app.put('/api/admin/documents/:id', requireAdmin, (req, res) => {
    const doc = loadDoc(req.params.id);
    if (doc.status !== 'draft') throw new UserError('발송한 문서는 고칠 수 없습니다.');
    const b = req.body || {};
    const title = String(b.title || '').trim().slice(0, 200);
    if (!title) throw new UserError('문서 제목을 적어 주세요.');
    const orderMode = b.orderMode === 'sequential' ? 'sequential' : 'parallel';
    const deadline = deadlineFromDate(b.deadline);
    const signers = Array.isArray(b.signers) ? b.signers : [];
    if (signers.length > 20) throw new UserError('서명자는 20명까지 지정할 수 있습니다.');
    signers.forEach((s, i) => {
      if (!String(s.name || '').trim()) throw new UserError(`${i + 1}번째 서명자의 이름을 적어 주세요.`);
      if (!EMAIL_RE.test(String(s.email || '').trim())) throw new UserError(`${i + 1}번째 서명자의 이메일이 올바르지 않습니다.`);
    });
    const fields = Array.isArray(b.fields) ? b.fields : [];
    if (fields.length > 200) throw new UserError('서명 칸이 너무 많습니다.');
    for (const f of fields) {
      const nums = [f.x, f.y, f.w, f.h].map(Number);
      if (!FIELD_TYPES.has(f.type) || !Number.isInteger(f.signer) || !signers[f.signer]
        || !Number.isInteger(f.page) || f.page < 0 || f.page >= doc.page_count
        || nums.some((n) => !Number.isFinite(n) || n < 0 || n > 1) || nums[2] <= 0 || nums[3] <= 0) {
        throw new UserError('서명 칸 정보가 올바르지 않습니다.');
      }
    }
    tx(() => {
      db.prepare('UPDATE documents SET title = ?, message = ?, order_mode = ?, deadline = ? WHERE id = ?')
        .run(title, String(b.message || '').slice(0, 1000) || null, orderMode, deadline, doc.id);
      db.prepare('DELETE FROM signers WHERE document_id = ?').run(doc.id);
      const ids = signers.map((s, i) => {
        const sid = newId();
        db.prepare('INSERT INTO signers (id, document_id, name, email, ord) VALUES (?, ?, ?, ?, ?)')
          .run(sid, doc.id, String(s.name).trim().slice(0, 50), String(s.email).trim().toLowerCase(), i + 1);
        return sid;
      });
      for (const f of fields) {
        db.prepare('INSERT INTO fields (id, document_id, signer_id, type, page, x, y, w, h) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(newId(), doc.id, ids[f.signer], f.type, f.page, +f.x, +f.y, +f.w, +f.h);
      }
    });
    res.json({ ok: true });
  });

  app.post('/api/admin/documents/:id/send', requireAdmin, wrapAsync(async (req, res) => {
    const doc = loadDoc(req.params.id);
    if (doc.status !== 'draft') throw new UserError('이미 발송한 문서입니다.');
    const signers = db.prepare('SELECT * FROM signers WHERE document_id = ? ORDER BY ord').all(doc.id);
    if (!signers.length) throw new UserError('서명자를 한 명 이상 지정해 주세요.');
    for (const s of signers) {
      const n = db.prepare("SELECT COUNT(*) AS n FROM fields WHERE signer_id = ? AND type = 'signature'").get(s.id).n;
      if (!n) throw new UserError(`${s.name}님의 서명 칸을 문서에 한 개 이상 놓아 주세요.`);
    }
    if (isPast(doc.deadline)) throw new UserError('마감일이 이미 지났습니다.');
    const sentAt = nowIso();
    db.prepare("UPDATE documents SET status = 'sent', sent_at = ? WHERE id = ?").run(sentAt, doc.id);
    audit(doc.id, `admin:${req.admin.id}`, 'sent', { signers: signers.length, order: doc.order_mode }, req);
    const sentDoc = { ...doc, status: 'sent', sent_at: sentAt };
    const first = doc.order_mode === 'sequential' ? signers.slice(0, 1) : signers;
    for (const s of first) await activateSigner(sentDoc, s, req);
    res.json({ ok: true });
  }));

  app.post('/api/admin/documents/:id/resend/:signerId', requireAdmin, wrapAsync(async (req, res) => {
    const doc = loadDoc(req.params.id);
    if (doc.status !== 'sent') throw new UserError('진행 중인 문서만 재발송할 수 있습니다.');
    const s = db.prepare("SELECT * FROM signers WHERE id = ? AND document_id = ? AND status = 'pending'").get(req.params.signerId, doc.id);
    if (!s) throw new UserError('지금 서명할 차례인 서명자에게만 재발송할 수 있습니다.');
    await activateSigner(doc, s, req, true);
    res.json({ ok: true });
  }));

  app.post('/api/admin/documents/:id/cancel', requireAdmin, (req, res) => {
    const doc = loadDoc(req.params.id);
    if (doc.status !== 'sent') throw new UserError('진행 중인 문서만 취소할 수 있습니다.');
    db.prepare("UPDATE documents SET status = 'canceled' WHERE id = ?").run(doc.id);
    audit(doc.id, `admin:${req.admin.id}`, 'canceled', null, req);
    res.json({ ok: true });
  });

  app.post('/api/admin/documents/:id/finalize', requireAdmin, wrapAsync(async (req, res) => {
    const doc = loadDoc(req.params.id);
    const left = db.prepare("SELECT COUNT(*) AS n FROM signers WHERE document_id = ? AND status != 'signed'").get(doc.id).n;
    if (doc.final_file || left || doc.status !== 'sent') throw new UserError('완료본을 만들 수 있는 상태가 아닙니다.');
    await finalizeDocument(doc.id);
    res.json({ ok: true });
  }));

  app.delete('/api/admin/documents/:id', requireAdmin, (req, res) => {
    const doc = loadDoc(req.params.id);
    if (doc.status !== 'draft') throw new UserError('발송하지 않은 초안만 지울 수 있습니다.');
    db.prepare('DELETE FROM documents WHERE id = ?').run(doc.id);
    removeFile(doc.original_file);
    audit(doc.id, `admin:${req.admin.id}`, 'deleted_draft', { title: doc.title }, req);
    res.json({ ok: true });
  });

  app.get('/api/admin/audit/verify', requireAdmin, (req, res) => res.json(verifyChain()));

  // ── 서명자 ──
  function loadSigner(req, { needSession = false } = {}) {
    expireOverdue();
    const token = String(req.params.token || '');
    const s = token.length >= 20 && db.prepare('SELECT * FROM signers WHERE token_hash = ?').get(sha256(token));
    if (!s) throw Object.assign(new UserError('유효하지 않은 링크입니다. 가장 최근에 받은 메일의 링크를 사용해 주세요.'), { status: 404 });
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(s.document_id);
    if (needSession) {
      if (s.status !== 'pending' || doc.status !== 'sent') throw new UserError('지금은 서명할 수 없는 문서입니다.');
      const sess = String(req.get('x-sign-session') || '');
      if (!s.session_hash || !sess || !safeEqual(sha256(sess), s.session_hash) || isPast(s.session_expires)) {
        throw Object.assign(new UserError('인증 시간이 지났습니다. 다시 인증해 주세요.'), { status: 401 });
      }
    }
    return { s, doc };
  }

  app.get('/api/sign/:token', (req, res) => {
    const { s, doc } = loadSigner(req);
    const owner = db.prepare('SELECT name FROM admins WHERE id = ?').get(doc.owner_id);
    if (s.status === 'pending' && doc.status === 'sent' && rateLimit(`viewed:${s.id}`, 1, 10 * 60_000)) {
      audit(doc.id, `signer:${s.id}`, 'viewed', null, req);
    }
    res.json({
      orgName: config.orgName, title: doc.title, message: doc.message, deadline: doc.deadline,
      requester: owner.name, signerName: s.name, email: maskEmail(s.email),
      signerStatus: s.status, docStatus: doc.status, pageCount: doc.page_count,
    });
  });

  app.post('/api/sign/:token/otp', wrapAsync(async (req, res) => {
    const { s, doc } = loadSigner(req);
    if (s.status !== 'pending' || doc.status !== 'sent') throw new UserError('지금은 서명할 수 없는 문서입니다.');
    if (s.otp_sent_at && Date.now() - new Date(s.otp_sent_at).getTime() < 60_000) {
      throw new UserError('인증번호는 1분에 한 번만 보낼 수 있습니다.');
    }
    if (s.otp_send_count >= 10) throw new UserError('인증번호 발송 횟수를 넘었습니다. 요청자에게 링크 재발송을 부탁해 주세요.');
    const code = otpCode();
    db.prepare('UPDATE signers SET otp_hash = ?, otp_expires = ?, otp_attempts = 0, otp_sent_at = ?, otp_send_count = otp_send_count + 1 WHERE id = ?')
      .run(sha256(`${s.id}:${code}`), addMinutes(OTP_MINUTES), nowIso(), s.id);
    await sendMail({
      to: s.email,
      subject: `[${config.orgName}] 전자서명 인증번호 ${code}`,
      text: `인증번호: ${code}\n\n${OTP_MINUTES}분 안에 입력해 주세요. 본인이 요청하지 않았다면 이 메일을 무시하세요.\n문서: ${doc.title}`,
    });
    audit(doc.id, `signer:${s.id}`, 'otp_sent', null, req);
    res.json({ ok: true });
  }));

  app.post('/api/sign/:token/verify', (req, res) => {
    const { s, doc } = loadSigner(req);
    if (s.status !== 'pending' || doc.status !== 'sent') throw new UserError('지금은 서명할 수 없는 문서입니다.');
    if (!s.otp_hash || isPast(s.otp_expires)) throw new UserError('인증번호가 만료되었습니다. 다시 받아 주세요.');
    if (s.otp_attempts >= 5) throw new UserError('5번 틀렸습니다. 인증번호를 다시 받아 주세요.');
    const code = String(req.body?.code || '').trim();
    if (!safeEqual(sha256(`${s.id}:${code}`), s.otp_hash)) {
      db.prepare('UPDATE signers SET otp_attempts = otp_attempts + 1 WHERE id = ?').run(s.id);
      audit(doc.id, `signer:${s.id}`, 'otp_failed', null, req);
      throw new UserError('인증번호가 맞지 않습니다.');
    }
    const session = randomToken();
    db.prepare(`UPDATE signers SET otp_hash = NULL, session_hash = ?, session_expires = ?, verified_at = ? WHERE id = ?`)
      .run(sha256(session), addMinutes(SIGN_SESSION_MINUTES), nowIso(), s.id);
    audit(doc.id, `signer:${s.id}`, 'otp_verified', { method: 'email_otp' }, req);
    res.json({ session });
  });

  app.get('/api/sign/:token/document.pdf', (req, res) => {
    const { s, doc } = loadSigner(req, { needSession: true });
    if (rateLimit(`docview:${s.id}`, 1, 10 * 60_000)) audit(doc.id, `signer:${s.id}`, 'document_viewed', null, req);
    res.set('Cache-Control', 'no-store').type('application/pdf').send(readFile(doc.original_file));
  });

  app.get('/api/sign/:token/fields', (req, res) => {
    const { s, doc } = loadSigner(req, { needSession: true });
    const fields = db.prepare('SELECT id, type, page, x, y, w, h FROM fields WHERE signer_id = ? ORDER BY page, y').all(s.id);
    res.json({ fields, name: s.name, today: kstDate(), pageCount: doc.page_count });
  });

  app.post('/api/sign/:token/complete', wrapAsync(async (req, res) => {
    const { s, doc } = loadSigner(req, { needSession: true });
    const b = req.body || {};
    if (b.agree !== true) throw new UserError('전자서명 동의에 체크해 주세요.');
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature || ''));
    const png = m && Buffer.from(m[1], 'base64');
    if (!png || png.length < 100 || png.length > 1_000_000 || png.readUInt32BE(0) !== 0x89504e47) {
      throw new UserError('서명을 그려 주세요.');
    }
    const fields = db.prepare('SELECT * FROM fields WHERE signer_id = ?').all(s.id);
    const texts = b.texts && typeof b.texts === 'object' ? b.texts : {};
    for (const f of fields) {
      if (f.type === 'text' && !String(texts[f.id] || '').trim()) throw new UserError('빈 글자 칸을 모두 채워 주세요.');
    }
    const signedAt = nowIso();
    const sigFile = saveFile(png);
    tx(() => {
      for (const f of fields) {
        const value = f.type === 'date' ? kstDate(signedAt) : f.type === 'name' ? s.name
          : f.type === 'text' ? String(texts[f.id]).trim().slice(0, 200) : null;
        db.prepare('UPDATE fields SET value = ? WHERE id = ?').run(value, f.id);
      }
      db.prepare(`UPDATE signers SET status = 'signed', signed_at = ?, signature_file = ?, ip = ?, user_agent = ?,
                  session_hash = NULL WHERE id = ?`)
        .run(signedAt, sigFile, req.ip, String(req.get('user-agent') || '').slice(0, 300), s.id);
    });
    audit(doc.id, `signer:${s.id}`, 'signed', { signatureSha256: sha256(png) }, req);

    const next = db.prepare("SELECT * FROM signers WHERE document_id = ? AND status = 'waiting' ORDER BY ord LIMIT 1").get(doc.id);
    const left = db.prepare("SELECT COUNT(*) AS n FROM signers WHERE document_id = ? AND status != 'signed'").get(doc.id).n;
    if (!left) {
      try { await finalizeDocument(doc.id); } catch (e) {
        console.error('완료본 생성 실패', e);
        audit(doc.id, 'system', 'finalize_failed', { message: e.message });
      }
    } else if (next && doc.order_mode === 'sequential') {
      await activateSigner(doc, next, null);
    }
    res.json({ ok: true, allDone: !left });
  }));

  app.post('/api/sign/:token/decline', wrapAsync(async (req, res) => {
    const { s, doc } = loadSigner(req, { needSession: true });
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (!reason) throw new UserError('거절 사유를 적어 주세요.');
    db.prepare("UPDATE signers SET status = 'declined', decline_reason = ?, session_hash = NULL WHERE id = ?").run(reason, s.id);
    db.prepare("UPDATE documents SET status = 'declined' WHERE id = ?").run(doc.id);
    audit(doc.id, `signer:${s.id}`, 'declined', { reason }, req);
    const owner = db.prepare('SELECT email FROM admins WHERE id = ?').get(doc.owner_id);
    await sendMail({
      to: owner.email,
      subject: `[${config.orgName}] 서명 거절: ${doc.title}`,
      text: `${s.name}님이 "${doc.title}" 문서의 서명을 거절했습니다.\n\n사유: ${reason}`,
    });
    res.json({ ok: true });
  }));

  // ── 진위 확인(누구나) ──
  app.get('/api/verify/:hash', (req, res) => {
    if (!rateLimit(`verify:${req.ip}`, 30, 60_000)) return res.status(429).json({ error: '잠시 뒤 다시 해 주세요.' });
    const h = String(req.params.hash).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(h)) throw new UserError('잘못된 값입니다.');
    const fin = db.prepare("SELECT * FROM documents WHERE final_hash = ? AND status = 'completed'").get(h);
    if (fin) {
      const signers = db.prepare('SELECT name, signed_at FROM signers WHERE document_id = ? ORDER BY ord').all(fin.id);
      return res.json({
        result: 'completed', title: fin.title, documentId: fin.id, completedAt: fin.completed_at,
        signers: signers.map((x) => ({ name: maskName(x.name), signedAt: x.signed_at })),
      });
    }
    const orig = db.prepare('SELECT id FROM documents WHERE original_hash = ?').get(h);
    res.json({ result: orig ? 'original' : 'unknown' });
  });

  // ── 오류 처리 ──
  app.use('/api', (req, res) => res.status(404).json({ error: '없는 주소입니다.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof UserError) return res.status(err.status || 400).json({ error: err.message });
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: `파일은 ${config.maxUploadMb}MB까지 올릴 수 있습니다.` });
    if (err?.type === 'entity.too.large') return res.status(400).json({ error: '보낸 내용이 너무 큽니다.' });
    console.error(err);
    res.status(500).json({ error: '서버 오류가 났습니다. 잠시 뒤 다시 시도해 주세요.' });
  });

  return app;
}
