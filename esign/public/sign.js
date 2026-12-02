import { $, esc, api, when } from './common.js';
import { renderPdf } from './pdfview.js';

const token = location.pathname.split('/').pop();
const base = `/api/sign/${encodeURIComponent(token)}`;
const view = $('#view');
let session = null;
let info = null;

const message = (icon, title, text) => {
  view.innerHTML = `<div class="card center"><div class="big-icon">${icon}</div><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p></div>`;
};

async function start() {
  try { info = await api('GET', base); } catch (e) { return message('⚠️', '링크를 열 수 없습니다', e.message); }
  $('#org').textContent = `${info.orgName} 전자서명`;
  if (info.signerStatus === 'signed') return message('✅', '이미 서명하셨습니다', '모든 서명이 끝나면 완료된 문서를 메일로 보내 드립니다.');
  if (info.signerStatus === 'declined') return message('🚫', '서명을 거절한 문서입니다', '');
  if (info.docStatus !== 'sent' || info.signerStatus !== 'pending') {
    const why = { completed: '이미 완료된 문서입니다.', canceled: '요청자가 서명 요청을 취소했습니다.', expired: '서명 기한이 지났습니다.', declined: '다른 서명자가 거절해 진행이 멈췄습니다.' };
    return message('⏸️', '지금은 서명할 수 없습니다', why[info.docStatus] || '아직 서명할 차례가 아닙니다.');
  }
  view.innerHTML = `
    <div class="card">
      <h2>${esc(info.title)}</h2>
      <p>${esc(info.signerName)}님, <b>${esc(info.requester)}</b>님이 이 문서에 서명을 요청했습니다.</p>
      ${info.message ? `<div class="notice">${esc(info.message)}</div>` : ''}
      <p class="muted">마감: ${when(info.deadline)} · ${info.pageCount}쪽</p>
    </div>
    <div class="card">
      <h2>본인 확인</h2>
      <p>서명 요청을 받은 이메일(<b>${esc(info.email)}</b>)로 인증번호 6자리를 보내 드립니다.</p>
      <button class="primary" id="send">인증번호 받기</button>
      <div id="codeBox" class="hidden">
        <label for="code">인증번호</label>
        <input type="text" id="code" class="otp" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
        <div class="row" style="margin-top:10px"><button class="primary" id="verify">확인</button><span class="spacer"></span><button class="small" id="again">다시 받기</button></div>
      </div>
      <div class="error" id="err"></div>
    </div>`;
  const err = (m) => { $('#err').textContent = m || ''; };
  const send = async () => {
    err();
    try { await api('POST', `${base}/otp`); $('#send').classList.add('hidden'); $('#codeBox').classList.remove('hidden'); $('#code').focus(); err('메일을 보냈습니다. 스팸함도 확인해 주세요.'); }
    catch (e) { err(e.message); }
  };
  $('#send').addEventListener('click', send);
  $('#again').addEventListener('click', send);
  const verify = async () => {
    err();
    try { session = (await api('POST', `${base}/verify`, { code: $('#code').value })).session; showDocument(); }
    catch (e) { err(e.message); }
  };
  $('#verify').addEventListener('click', verify);
  $('#code').addEventListener('keydown', (e) => { if (e.key === 'Enter') verify(); });
}

async function showDocument() {
  const H = { 'X-Sign-Session': session };
  const { fields, name, today } = await api('GET', `${base}/fields`, undefined, H);
  view.innerHTML = `
    <div class="notice" style="margin-bottom:14px">깜빡이는 칸을 눌러 서명해 주세요. 서명은 한 번 그리면 내 서명 칸 모두에 들어갑니다.</div>
    <div class="pages" id="pages"><p class="muted">문서를 불러오는 중…</p></div>
    <div style="height:110px"></div>
    <div class="bottom-bar">
      <label style="margin:0;font-weight:400"><input type="checkbox" id="agree"> 문서 내용을 확인했으며, 전자서명이 자필 서명과 같은 효력을 갖는 데 동의합니다.</label>
      <div class="row"><button class="danger small" id="decline">거절</button><button class="primary" id="done">서명 완료</button></div>
      <div class="error" id="err" style="width:100%;text-align:center;margin:0"></div>
    </div>`;
  const pages = await renderPdf($('#pages'), { url: `${base}/document.pdf`, httpHeaders: H });
  let signature = null;
  const texts = {};
  const draw = () => {
    pages.forEach((p) => p.el.querySelectorAll('.field').forEach((n) => n.remove()));
    for (const f of fields) {
      const el = document.createElement('div');
      el.className = 'field';
      el.style.cssText = `--c:#1f4e9c;left:${f.x * 100}%;top:${f.y * 100}%;width:${f.w * 100}%;height:${f.h * 100}%`;
      if (f.type === 'signature') {
        el.classList.add('sign-target');
        if (signature) { el.classList.add('done'); el.innerHTML = `<img alt="서명" src="${signature}">`; } else el.textContent = '여기에 서명';
        el.addEventListener('click', openPad);
      } else if (f.type === 'text') {
        el.innerHTML = `<input type="text" placeholder="입력" maxlength="200" value="${esc(texts[f.id] || '')}">`;
        el.querySelector('input').addEventListener('input', (e) => { texts[f.id] = e.target.value; });
      } else {
        el.classList.add('done');
        el.textContent = f.type === 'name' ? name : today;
      }
      pages[f.page]?.el.append(el);
    }
  };
  function openPad() {
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `<div class="box"><h2 style="margin-top:0">서명 그리기</h2>
      <canvas class="pad"></canvas>
      <div class="row" style="margin-top:10px"><button class="small" data-a="clear">지우기</button><span class="spacer"></span>
      <button data-a="close">닫기</button><button class="primary" data-a="ok">이 서명 사용</button></div></div>`;
    document.body.append(m);
    const c = m.querySelector('canvas');
    const r = c.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    c.width = r.width * dpr; c.height = r.height * dpr;
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr); ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
    let drawing = false; let drawn = false; let last = null;
    const pt = (e) => { const b = c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    c.addEventListener('pointerdown', (e) => { drawing = true; last = pt(e); c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pt(e); ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke(); last = p; drawn = true;
    });
    c.addEventListener('pointerup', () => { drawing = false; });
    m.addEventListener('click', (e) => {
      const a = e.target.dataset.a;
      if (a === 'clear') { ctx.clearRect(0, 0, c.width, c.height); drawn = false; }
      if (a === 'close') m.remove();
      if (a === 'ok') {
        if (!drawn) return alert('서명을 그려 주세요.');
        signature = trim(c); m.remove(); draw();
      }
    });
  }
  draw();

  const err = (t) => { $('#err').textContent = t || ''; };
  $('#done').addEventListener('click', async () => {
    err();
    if (!signature) return err('서명 칸을 눌러 서명을 그려 주세요.');
    if (fields.some((f) => f.type === 'text' && !String(texts[f.id] || '').trim())) return err('빈 글자 칸을 채워 주세요.');
    if (!$('#agree').checked) return err('동의에 체크해 주세요.');
    $('#done').disabled = true;
    try {
      const r = await api('POST', `${base}/complete`, { signature, texts, agree: true }, H);
      message('✅', '서명을 마쳤습니다', r.allDone ? '모든 서명이 끝났습니다. 완료된 문서를 메일로 보내 드렸습니다.' : '다른 서명자의 서명이 끝나면 완료된 문서를 메일로 보내 드립니다.');
    } catch (e) { err(e.message); $('#done').disabled = false; }
  });
  $('#decline').addEventListener('click', async () => {
    const reason = prompt('거절 사유를 적어 주세요. 요청자에게 전달됩니다.');
    if (!reason) return;
    try { await api('POST', `${base}/decline`, { reason }, H); message('🚫', '서명을 거절했습니다', '요청자에게 알렸습니다.'); }
    catch (e) { err(e.message); }
  });
}

// 그린 부분만 잘라 PNG로 만든다
function trim(canvas) {
  const ctx = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  const data = ctx.getImageData(0, 0, w, h).data;
  let x0 = w; let y0 = h; let x1 = 0; let y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

start();
