// 전체 흐름 시험: 관리자 로그인 → PDF 올리기 → 서명 칸 → 발송 → 인증번호 → 서명(2명, 차례로) → 완료본 → 진위 확인
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esign-test-'));
process.env.DATA_DIR = dataDir;
process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.SMTP_HOST = '';

const { createApp } = await import('../src/app.js');
const { db, nowIso } = await import('../src/db.js');
const { hashPassword } = await import('../src/crypto.js');
const { verifyChain } = await import('../src/audit.js');

let server; let base; let cookie = '';
const outbox = path.join(dataDir, 'outbox');
const mails = () => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort().map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8'))) : []);
const lastMailTo = (to, re) => mails().filter((m) => m.to === to && (!re || re.test(m.subject))).at(-1);

async function call(method, url, body, headers = {}) {
  const h = { 'x-requested-with': 'esign', cookie, ...headers };
  let payload = body;
  if (body && !(body instanceof FormData)) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const res = await fetch(base + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}

before(async () => {
  db.prepare('INSERT INTO admins (email, name, pw_hash, created_at) VALUES (?, ?, ?, ?)')
    .run('admin@example.ac.kr', '기획처장', hashPassword('correct-horse-1'), nowIso());
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('전체 서명 흐름', async () => {
  assert.equal((await call('GET', '/api/admin/documents')).status, 401);
  assert.equal((await call('POST', '/api/admin/login', { email: 'admin@example.ac.kr', password: 'wrong' })).status, 401);
  assert.equal((await call('POST', '/api/admin/login', { email: 'admin@example.ac.kr', password: 'correct-horse-1' })).status, 200);

  // 2쪽짜리 PDF
  const src = await PDFDocument.create();
  src.addPage([595, 842]); src.addPage([595, 842]);
  const pdfBytes = Buffer.from(await src.save());
  const fd = new FormData();
  fd.append('title', '시험 계약서');
  fd.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), 'test.pdf');
  const created = await call('POST', '/api/admin/documents', fd);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.id;

  // PDF가 아니면 거절
  const bad = new FormData();
  bad.append('file', new Blob([Buffer.from('hello')]), 'x.pdf');
  assert.equal((await call('POST', '/api/admin/documents', bad)).status, 400);

  // 서명 칸 없이 발송하면 거절
  await call('PUT', `/api/admin/documents/${id}`, {
    title: '시험 계약서', orderMode: 'sequential', signers: [{ name: '김교수', email: 'kim@example.com' }], fields: [],
  });
  assert.equal((await call('POST', `/api/admin/documents/${id}/send`)).status, 400);

  const put = await call('PUT', `/api/admin/documents/${id}`, {
    title: '시험 계약서', message: '확인 부탁드립니다', orderMode: 'sequential',
    signers: [{ name: '김교수', email: 'kim@example.com' }, { name: '이직원', email: 'lee@example.com' }],
    fields: [
      { signer: 0, type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.25, h: 0.06 },
      { signer: 0, type: 'name', page: 1, x: 0.1, y: 0.75, w: 0.2, h: 0.03 },
      { signer: 0, type: 'date', page: 1, x: 0.4, y: 0.75, w: 0.2, h: 0.03 },
      { signer: 1, type: 'signature', page: 1, x: 0.6, y: 0.8, w: 0.25, h: 0.06 },
      { signer: 1, type: 'text', page: 0, x: 0.1, y: 0.1, w: 0.4, h: 0.03 },
    ],
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal((await call('POST', `/api/admin/documents/${id}/send`)).status, 200);
  // 차례로 서명: 첫 사람에게만 메일
  assert.ok(lastMailTo('kim@example.com', /서명 요청/));
  assert.equal(lastMailTo('lee@example.com'), undefined);
  assert.equal((await call('PUT', `/api/admin/documents/${id}`, { title: 'x' })).status, 400);

  const png = 'data:image/png;base64,' + (await (async () => {
    // 1x1보다 큰 PNG 하나 만들기: pdf-lib 없이 최소 PNG
    const { deflateSync } = await import('node:zlib');
    const w = 60; const h = 20;
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4; raw[o + 3] = (x + y) % 3 ? 255 : 0; }
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const td = Buffer.concat([Buffer.from(type), data]);
      const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
      return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
  })());

  async function signAs(email, extra = {}) {
    const link = /\/s\/([\w-]+)/.exec(lastMailTo(email, /서명 요청/).text)[1];
    const S = `/api/sign/${link}`;
    const info = await call('GET', S);
    assert.equal(info.status, 200);
    assert.equal(info.body.signerStatus, 'pending');
    assert.equal((await call('GET', `${S}/document.pdf`)).status, 401);
    assert.equal((await call('POST', `${S}/otp`)).status, 200);
    assert.equal((await call('POST', `${S}/otp`)).status, 400, '1분 안에 재발송 막기');
    assert.equal((await call('POST', `${S}/verify`, { code: '000000x' })).status, 400);
    const code = /인증번호 (\d{6})/.exec(lastMailTo(email, /인증번호/).subject)[1];
    const v = await call('POST', `${S}/verify`, { code });
    assert.equal(v.status, 200);
    const H = { 'x-sign-session': v.body.session };
    const pdf = await call('GET', `${S}/document.pdf`, undefined, H);
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
    const { body: f } = await call('GET', `${S}/fields`, undefined, H);
    const texts = Object.fromEntries(f.fields.filter((x) => x.type === 'text').map((x) => [x.id, extra.text || '']));
    assert.equal((await call('POST', `${S}/complete`, { signature: png, texts, agree: false }, H)).status, 400);
    const done = await call('POST', `${S}/complete`, { signature: png, texts, agree: true }, H);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    // 서명 후 같은 세션으로 다시 못 함
    assert.equal((await call('POST', `${S}/complete`, { signature: png, texts, agree: true }, H)).status, 400);
    return done.body;
  }

  const r1 = await signAs('kim@example.com');
  assert.equal(r1.allDone, false);
  assert.ok(lastMailTo('lee@example.com', /서명 요청/), '다음 사람에게 차례가 넘어감');
  // 글자 칸이 비어 있으면 거절되는지는 signAs 안에서 확인하기 어려우므로 채워서 진행
  const r2 = await signAs('lee@example.com', { text: '학과: 교육학과' });
  assert.equal(r2.allDone, true);

  const detail = await call('GET', `/api/admin/documents/${id}`);
  assert.equal(detail.body.status, 'completed');
  assert.ok(detail.body.final_hash);
  const fin = await call('GET', `/api/admin/documents/${id}/final.pdf`);
  const finPdf = await PDFDocument.load(fin.body);
  assert.ok(finPdf.getPageCount() >= 3, '원본 2쪽 + 인증서');
  assert.equal(crypto.createHash('sha256').update(fin.body).digest('hex'), detail.body.final_hash);
  fs.writeFileSync(path.join(os.tmpdir(), 'esign-sample-final.pdf'), fin.body);

  // 완료 메일은 요청자와 서명자 모두에게
  for (const to of ['admin@example.ac.kr', 'kim@example.com', 'lee@example.com']) {
    assert.ok(lastMailTo(to, /서명 완료/), `${to} 완료 메일`);
  }

  const ok = await call('GET', `/api/verify/${detail.body.final_hash}`);
  assert.equal(ok.body.result, 'completed');
  assert.equal(ok.body.signers[0].name, '김*수');
  const tampered = Buffer.from(fin.body); tampered[tampered.length - 10] ^= 1;
  const no = await call('GET', `/api/verify/${crypto.createHash('sha256').update(tampered).digest('hex')}`);
  assert.equal(no.body.result, 'unknown');

  assert.deepEqual(verifyChain().ok, true);
  assert.throws(() => db.prepare("UPDATE audit_logs SET action = 'x'").run(), /append-only/);
});

function crc32(buf) {
  let c; const table = crc32.t || (crc32.t = Array.from({ length: 256 }, (_, n) => {
    c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
