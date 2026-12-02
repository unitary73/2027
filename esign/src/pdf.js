import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from 'fontkit';
import { config } from './config.js';

const require = createRequire(import.meta.url);
const fontRegular = fs.readFileSync(require.resolve('@kfonts/nanum-gothic/src/NanumGothic.ttf'));
const fontBold = fs.readFileSync(require.resolve('@kfonts/nanum-gothic/src/NanumGothicBold.ttf'));

const kstFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
export const kst = (iso) => (iso ? `${kstFmt.format(new Date(iso))} (KST)` : '-');
export const kstDate = (iso) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(iso ? new Date(iso) : new Date());

// 올린 PDF가 쓸 수 있는지 확인하고 쪽수를 돌려준다
export async function inspectPdf(buf) {
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new UserError('PDF 파일이 아닙니다.');
  let pdf;
  try {
    pdf = await PDFDocument.load(buf);
  } catch (e) {
    if (/encrypt/i.test(e.message)) throw new UserError('암호가 걸린 PDF는 올릴 수 없습니다. 암호를 풀고 다시 저장해 주세요.');
    throw new UserError('PDF를 읽을 수 없습니다. 다른 프로그램에서 PDF로 다시 저장해 주세요.');
  }
  const pages = pdf.getPages();
  if (pages.some((p) => p.getRotation().angle % 360 !== 0)) {
    throw new UserError('회전된 페이지가 있는 PDF입니다. "PDF로 인쇄"로 다시 저장한 뒤 올려 주세요.');
  }
  return { pageCount: pages.length };
}

export class UserError extends Error {}

const LABEL = {
  created: '문서 생성', updated: '문서 수정', sent: '서명 요청 발송', invite_sent: '서명 요청 메일 발송',
  link_resent: '서명 링크 재발송', viewed: '서명 링크 열람', otp_sent: '인증번호 발송', otp_failed: '인증번호 틀림',
  otp_verified: '본인 인증 완료', document_viewed: '문서 열람', signed: '서명 완료', declined: '서명 거절',
  completed: '모든 서명 완료', canceled: '요청 취소', expired: '기한 만료', finalize_failed: '완료본 생성 실패',
};
export const actionLabel = (a) => LABEL[a] || a;

function fitText(font, text, maxW, maxSize) {
  let size = maxSize;
  while (size > 5 && font.widthOfTextAtSize(text, size) > maxW) size -= 0.5;
  return size;
}

function wrap(font, text, size, maxW) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const ch of para) {
      if (font.widthOfTextAtSize(line + ch, size) > maxW && line) { lines.push(line); line = ''; }
      line += ch;
    }
    lines.push(line);
  }
  return lines;
}

/**
 * 원본에 서명·글자를 얹고 맨 뒤에 감사추적인증서를 붙인 완료본을 만든다.
 * signatures: { [signerId]: Buffer(PNG) }
 */
export async function buildFinalPdf({ doc, owner, original, signers, fields, signatures, events }) {
  const pdf = await PDFDocument.load(original);
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fontRegular, { subset: true });
  const bold = await pdf.embedFont(fontBold, { subset: true });
  const pages = pdf.getPages();

  const images = {};
  for (const [sid, png] of Object.entries(signatures)) images[sid] = await pdf.embedPng(png);
  const signerById = Object.fromEntries(signers.map((s) => [s.id, s]));

  for (const f of fields) {
    const page = pages[f.page];
    if (!page) continue;
    const box = page.getCropBox();
    const w = f.w * box.width;
    const h = f.h * box.height;
    const x = box.x + f.x * box.width;
    const y = box.y + box.height - f.y * box.height - h;

    if (f.type === 'signature') {
      const img = images[f.signer_id];
      if (!img) continue;
      const scale = Math.min(w / img.width, h / img.height);
      const iw = img.width * scale; const ih = img.height * scale;
      page.drawImage(img, { x: x + (w - iw) / 2, y: y + (h - ih) / 2, width: iw, height: ih });
    } else {
      const text = f.type === 'name' ? signerById[f.signer_id]?.name : f.value;
      if (!text) continue;
      const size = fitText(font, text, w - 2, Math.min(h * 0.7, 14));
      page.drawText(text, { x: x + 1, y: y + (h - size) / 2 + size * 0.15, size, font, color: rgb(0, 0, 0) });
    }
  }

  // 감사추적인증서
  const A4 = [595.28, 841.89];
  const M = 50;
  let page = pdf.addPage(A4);
  let cy = A4[1] - M;
  const line = (text, { size = 9.5, f = font, color = rgb(0.1, 0.1, 0.1), indent = 0, gap = 4 } = {}) => {
    for (const l of wrap(f, text, size, A4[0] - M * 2 - indent)) {
      if (cy - size < M + 20) { page = pdf.addPage(A4); cy = A4[1] - M; }
      page.drawText(l, { x: M + indent, y: cy - size, size, font: f, color });
      cy -= size + gap;
    }
  };
  const rule = () => {
    cy -= 4;
    page.drawLine({ start: { x: M, y: cy }, end: { x: A4[0] - M, y: cy }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) });
    cy -= 10;
  };

  line('전자서명 감사추적인증서', { size: 18, f: bold, gap: 8 });
  line(`${config.orgName} 전자서명 시스템`, { size: 10, color: rgb(0.4, 0.4, 0.4), gap: 6 });
  rule();
  line(`문서 제목: ${doc.title}`, { f: bold, size: 11 });
  line(`문서 번호: ${doc.id}`);
  line(`요청자: ${owner.name} (${owner.email})`);
  line(`서명 요청: ${kst(doc.sent_at)}`);
  line(`서명 완료: ${kst(doc.completed_at)}`);
  line(`쪽수: 원본 ${doc.page_count}쪽 + 인증서`);
  line(`원본 SHA-256: ${doc.original_hash}`, { size: 8.5 });
  rule();

  signers.forEach((s, i) => {
    line(`서명자 ${i + 1}. ${s.name}`, { f: bold, size: 11 });
    line(`이메일: ${s.email}`, { indent: 10 });
    line('본인 확인: 이메일 인증번호(OTP)', { indent: 10 });
    line(`인증 시각: ${kst(s.verified_at)}`, { indent: 10 });
    line(`서명 시각: ${kst(s.signed_at)}`, { indent: 10 });
    line(`접속 IP: ${s.ip || '-'}`, { indent: 10 });
    line(`기기 정보: ${s.user_agent || '-'}`, { indent: 10, size: 8 });
    cy -= 4;
  });
  rule();

  line('처리 기록', { f: bold, size: 11 });
  for (const e of events) {
    const who = e.actor.startsWith('signer:') ? signerById[e.actor.slice(7)]?.name || '서명자'
      : e.actor.startsWith('admin:') ? owner.name : '시스템';
    line(`${kst(e.at)}  ${actionLabel(e.action)} · ${who}${e.ip ? ` · ${e.ip}` : ''}`, { size: 8.5, gap: 3 });
  }
  rule();
  line('이 인증서는 위 문서에 대한 서명 과정을 기록한 것입니다. 완료본 파일의 SHA-256 값은 서버에 따로 보관되며, '
    + `${config.baseUrl}/verify 에 파일을 넣으면 위·변조 여부를 확인할 수 있습니다.`, { size: 8.5, color: rgb(0.35, 0.35, 0.35) });

  pdf.setTitle(doc.title);
  pdf.setProducer(`${config.orgName} 전자서명`);
  pdf.setModificationDate(new Date(doc.completed_at));
  return Buffer.from(await pdf.save());
}
