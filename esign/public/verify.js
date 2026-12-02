import { $, esc, api, when } from './common.js';

const drop = $('#drop'); const file = $('#file'); const out = $('#out');

async function check(f) {
  if (!f) return;
  out.innerHTML = '<p class="muted">확인하는 중…</p>';
  const buf = await f.arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
  try {
    const r = await api('GET', `/api/verify/${hash}`);
    if (r.result === 'completed') {
      out.innerHTML = `<div class="notice" style="background:#e3f5ec;border-color:#b5e0c8">
        <b>✅ 진본입니다.</b> 서명 완료 후 한 글자도 바뀌지 않았습니다.</div>
        <table style="margin-top:10px">
          <tr><th>문서 제목</th><td>${esc(r.title)}</td></tr>
          <tr><th>문서 번호</th><td class="hash">${esc(r.documentId)}</td></tr>
          <tr><th>완료 시각</th><td>${when(r.completedAt)}</td></tr>
          ${r.signers.map((s, i) => `<tr><th>서명자 ${i + 1}</th><td>${esc(s.name)} · ${when(s.signedAt)}</td></tr>`).join('')}
        </table>`;
    } else if (r.result === 'original') {
      out.innerHTML = '<div class="notice">이 파일은 서명 전 <b>원본</b>입니다. 서명 완료본이 아닙니다.</div>';
    } else {
      out.innerHTML = `<div class="notice" style="background:#fde8e6;border-color:#f3c0ba"><b>❌ 일치하는 문서가 없습니다.</b>
        이 시스템에서 만든 완료본이 아니거나, 완료 후 내용이 바뀐 파일입니다.</div>`;
    }
    out.insertAdjacentHTML('beforeend', `<p class="muted">SHA-256: <span class="hash">${hash}</span></p>`);
  } catch (e) { out.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}

drop.addEventListener('click', () => file.click());
file.addEventListener('change', () => check(file.files[0]));
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); check(e.dataTransfer.files[0]); });
