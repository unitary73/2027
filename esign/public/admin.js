import { $, esc, api, when, dateOnly, DOC_STATUS, SIGNER_STATUS, FIELD_LABEL, COLORS, ACTION } from './common.js';
import { renderPdf } from './pdfview.js';

const view = $('#view');

async function guard(fn) {
  try { await fn(); } catch (e) {
    if (e.status === 401) { location.href = '/login'; return; }
    alert(e.message);
  }
}

// ───────── 목록 ─────────
async function showList() {
  const docs = await api('GET', '/api/admin/documents');
  view.innerHTML = `
    <div class="card">
      <div class="row"><h2 style="margin:0">문서함</h2><span class="spacer"></span>
        <button id="chain" class="small">감사 기록 무결성 확인</button>
        <a class="btn primary" href="#/new">+ 새 서명 요청</a></div>
      <div style="overflow-x:auto;margin-top:12px">
      <table>
        <thead><tr><th>제목</th><th>상태</th><th>서명</th><th>요청자</th><th>만든 날</th><th>마감</th></tr></thead>
        <tbody>${docs.map((d) => `
          <tr class="click" data-id="${esc(d.id)}">
            <td>${esc(d.title)}</td>
            <td><span class="badge ${esc(d.status)}">${DOC_STATUS[d.status] || esc(d.status)}</span></td>
            <td>${d.signed_count} / ${d.signer_count}</td>
            <td>${esc(d.owner_name)}</td>
            <td>${when(d.created_at)}</td>
            <td>${d.status === 'sent' ? dateOnly(d.deadline) : '-'}</td>
          </tr>`).join('') || '<tr><td colspan="6" class="muted">아직 문서가 없습니다.</td></tr>'}
        </tbody>
      </table></div>
    </div>`;
  view.querySelectorAll('tr.click').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/doc/${tr.dataset.id}`; }));
  $('#chain').addEventListener('click', () => guard(async () => {
    const r = await api('GET', '/api/admin/audit/verify');
    alert(r.ok ? `감사 기록 ${r.count}건이 모두 온전합니다.` : `경고: ${r.brokenAt}번 기록부터 해시가 맞지 않습니다. 기록이 바뀌었을 수 있습니다.`);
  }));
}

// ───────── 새 문서 ─────────
function showNew() {
  view.innerHTML = `
    <div class="card" style="max-width:640px;margin:0 auto">
      <h2>새 서명 요청</h2>
      <label for="title">문서 제목</label>
      <input type="text" id="title" placeholder="예: 2027학년도 교원 임용 계약서">
      <label>PDF 파일</label>
      <div class="drop" id="drop">여기에 PDF를 끌어다 놓거나 눌러서 고르세요<br><span class="muted">한글(HWP) 문서는 "PDF로 저장" 후 올려 주세요</span></div>
      <input type="file" id="file" accept="application/pdf,.pdf" class="hidden">
      <div class="muted" id="fname" style="margin-top:6px"></div>
      <div class="error" id="err"></div>
      <div class="row" style="margin-top:10px"><a class="btn" href="#/">취소</a><span class="spacer"></span>
        <button class="primary" id="go">올리고 다음 단계로</button></div>
    </div>`;
  const file = $('#file'); const drop = $('#drop');
  let picked = null;
  const pick = (f) => { picked = f; $('#fname').textContent = f ? `선택한 파일: ${f.name}` : ''; if (f && !$('#title').value) $('#title').value = f.name.replace(/\.pdf$/i, ''); };
  drop.addEventListener('click', () => file.click());
  file.addEventListener('change', () => pick(file.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files[0]); });
  $('#go').addEventListener('click', async () => {
    $('#err').textContent = '';
    if (!picked) { $('#err').textContent = 'PDF 파일을 골라 주세요.'; return; }
    const fd = new FormData();
    fd.append('title', $('#title').value);
    fd.append('file', picked);
    $('#go').disabled = true;
    try {
      const { id } = await api('POST', '/api/admin/documents', fd);
      location.hash = `#/doc/${id}`;
    } catch (e) { $('#err').textContent = e.message; $('#go').disabled = false; }
  });
}

// ───────── 초안 편집기 ─────────
const SIZE = { signature: [140, 50], name: [90, 22], date: [90, 22], text: [150, 22] };

async function showEditor(doc) {
  const st = {
    title: doc.title, message: doc.message || '', orderMode: doc.order_mode, deadline: dateOnly(doc.deadline),
    signers: doc.signers.map((s) => ({ name: s.name, email: s.email })),
    fields: doc.fields.map((f) => ({ ...f, signer: doc.signers.findIndex((s) => s.id === f.signer_id) })),
    cur: 0, tool: 'signature',
  };
  if (!st.signers.length) st.signers.push({ name: '', email: '' });

  view.innerHTML = `
    <div class="editor">
      <aside>
        <div class="card">
          <h2>1. 문서 정보</h2>
          <label for="title">제목</label><input type="text" id="title">
          <label for="msg">서명자에게 남길 말 (선택)</label><textarea id="msg" placeholder="예: 내용 확인 후 서명 부탁드립니다."></textarea>
          <label for="deadline">마감일</label><input type="date" id="deadline">
        </div>
        <div class="card">
          <h2>2. 서명자</h2>
          <div id="signers"></div>
          <button class="small" id="addSigner">+ 서명자 추가</button>
          <label>서명 순서</label>
          <div class="row">
            <label style="font-weight:400;margin:0"><input type="radio" name="order" value="parallel"> 동시에</label>
            <label style="font-weight:400;margin:0"><input type="radio" name="order" value="sequential"> 위에서부터 차례로</label>
          </div>
        </div>
        <div class="card">
          <h2>3. 서명 칸 놓기</h2>
          <label for="cur">누구의 칸인가요?</label><select id="cur"></select>
          <label>무엇을 놓을까요?</label>
          <div class="tools" id="tools">${Object.entries(FIELD_LABEL).map(([k, v]) => `<button class="small" data-t="${k}">${v}</button>`).join('')}</div>
          <p class="muted">문서 위를 누르면 칸이 생깁니다. 칸은 끌어서 옮기고, 오른쪽 아래 모서리로 크기를 바꿉니다. 이름·날짜는 서명할 때 자동으로 채워집니다.</p>
        </div>
        <div class="error" id="err"></div>
        <div class="row">
          <button class="danger small" id="del">초안 삭제</button><span class="spacer"></span>
          <button id="save">저장</button>
          <button class="primary" id="send">서명 요청 보내기</button>
        </div>
      </aside>
      <section><div class="pages" id="pages"><p class="muted">문서를 불러오는 중…</p></div></section>
    </div>`;

  $('#title').value = st.title;
  $('#msg').value = st.message;
  $('#deadline').value = st.deadline;
  view.querySelector(`input[name=order][value=${st.orderMode}]`).checked = true;

  const drawSigners = () => {
    $('#signers').innerHTML = st.signers.map((s, i) => `
      <div class="signer-row" data-i="${i}">
        <span class="dot" style="background:${COLORS[i % COLORS.length]}"></span>
        <input type="text" placeholder="이름" value="${esc(s.name)}" data-k="name">
        <input type="email" placeholder="이메일" value="${esc(s.email)}" data-k="email">
        <button class="small" data-rm title="빼기">×</button>
      </div>`).join('');
    $('#cur').innerHTML = st.signers.map((s, i) => `<option value="${i}">${i + 1}. ${esc(s.name || '(이름 없음)')}</option>`).join('');
    st.cur = Math.min(st.cur, st.signers.length - 1);
    $('#cur').value = String(st.cur);
  };
  $('#signers').addEventListener('input', (e) => {
    const row = e.target.closest('.signer-row');
    st.signers[+row.dataset.i][e.target.dataset.k] = e.target.value;
    if (e.target.dataset.k === 'name') {
      $('#cur').options[+row.dataset.i].textContent = `${+row.dataset.i + 1}. ${e.target.value || '(이름 없음)'}`;
      drawFields();
    }
  });
  $('#signers').addEventListener('click', (e) => {
    if (!e.target.matches('[data-rm]')) return;
    const i = +e.target.closest('.signer-row').dataset.i;
    if (st.signers.length === 1) return;
    st.signers.splice(i, 1);
    st.fields = st.fields.filter((f) => f.signer !== i).map((f) => ({ ...f, signer: f.signer > i ? f.signer - 1 : f.signer }));
    drawSigners(); drawFields();
  });
  $('#addSigner').addEventListener('click', () => { st.signers.push({ name: '', email: '' }); st.cur = st.signers.length - 1; drawSigners(); });
  $('#cur').addEventListener('change', () => { st.cur = +$('#cur').value; });
  const setTool = (t) => { st.tool = t; $('#tools').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.t === t)); };
  $('#tools').addEventListener('click', (e) => { if (e.target.dataset.t) setTool(e.target.dataset.t); });
  setTool('signature');
  drawSigners();

  let pages = [];
  function drawFields() {
    pages.forEach((p) => p.el.querySelectorAll('.field').forEach((n) => n.remove()));
    st.fields.forEach((f, idx) => {
      const p = pages[f.page]; if (!p) return;
      const el = document.createElement('div');
      el.className = 'field edit';
      el.style.cssText = `--c:${COLORS[f.signer % COLORS.length]};left:${f.x * 100}%;top:${f.y * 100}%;width:${f.w * 100}%;height:${f.h * 100}%`;
      el.innerHTML = `<span>${esc(st.signers[f.signer]?.name || '')} ${FIELD_LABEL[f.type]}</span><button class="del" title="지우기">×</button><span class="rs"></span>`;
      el.querySelector('.del').addEventListener('click', (e) => { e.stopPropagation(); st.fields.splice(idx, 1); drawFields(); });
      el.addEventListener('pointerdown', (e) => startDrag(e, f, el, e.target.classList.contains('rs')));
      el.addEventListener('click', (e) => e.stopPropagation());
      p.el.append(el);
    });
  }
  function startDrag(e, f, el, resize) {
    if (e.target.classList.contains('del')) return;
    e.preventDefault(); e.stopPropagation();
    const rect = el.parentElement.getBoundingClientRect();
    const sx = e.clientX; const sy = e.clientY; const o = { ...f };
    const move = (ev) => {
      const dx = (ev.clientX - sx) / rect.width; const dy = (ev.clientY - sy) / rect.height;
      if (resize) {
        f.w = Math.max(0.03, Math.min(1 - f.x, o.w + dx)); f.h = Math.max(0.015, Math.min(1 - f.y, o.h + dy));
      } else {
        f.x = Math.max(0, Math.min(1 - f.w, o.x + dx)); f.y = Math.max(0, Math.min(1 - f.h, o.y + dy));
      }
      Object.assign(el.style, { left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%` });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  pages = await renderPdf($('#pages'), { url: `/api/admin/documents/${doc.id}/original.pdf` });
  pages.forEach((p, pi) => p.el.addEventListener('click', (e) => {
    const r = p.el.getBoundingClientRect();
    const [wPt, hPt] = SIZE[st.tool];
    const w = Math.min(wPt / p.ptW, 1); const h = Math.min(hPt / p.ptH, 1);
    const x = Math.max(0, Math.min(1 - w, (e.clientX - r.left) / r.width - w / 2));
    const y = Math.max(0, Math.min(1 - h, (e.clientY - r.top) / r.height - h / 2));
    st.fields.push({ signer: st.cur, type: st.tool, page: pi, x, y, w, h });
    drawFields();
  }));
  drawFields();

  const payload = () => ({
    title: $('#title').value, message: $('#msg').value, deadline: $('#deadline').value,
    orderMode: view.querySelector('input[name=order]:checked').value, signers: st.signers,
    fields: st.fields.map(({ signer, type, page, x, y, w, h }) => ({ signer, type, page, x, y, w, h })),
  });
  const err = (m) => { $('#err').textContent = m || ''; };
  $('#save').addEventListener('click', async () => {
    err(); try { await api('PUT', `/api/admin/documents/${doc.id}`, payload()); err('저장했습니다.'); } catch (e) { err(e.message); }
  });
  $('#send').addEventListener('click', async () => {
    err();
    if (!confirm('서명자에게 요청 메일을 보냅니다. 보낸 뒤에는 문서를 고칠 수 없습니다. 보낼까요?')) return;
    $('#send').disabled = true;
    try {
      await api('PUT', `/api/admin/documents/${doc.id}`, payload());
      await api('POST', `/api/admin/documents/${doc.id}/send`);
      route();
    } catch (e) { err(e.message); $('#send').disabled = false; }
  });
  $('#del').addEventListener('click', () => guard(async () => {
    if (!confirm('이 초안을 지울까요?')) return;
    await api('DELETE', `/api/admin/documents/${doc.id}`);
    location.hash = '#/';
  }));
}

// ───────── 진행/완료 문서 ─────────
function showDetail(doc) {
  const nameOf = (actor) => {
    if (actor.startsWith('signer:')) return doc.signers.find((s) => s.id === actor.slice(7))?.name || '서명자';
    if (actor.startsWith('admin:')) return '관리자';
    return '시스템';
  };
  const allSigned = doc.signers.every((s) => s.status === 'signed');
  view.innerHTML = `
    <div class="card">
      <div class="row"><h2 style="margin:0">${esc(doc.title)}</h2>
        <span class="badge ${esc(doc.status)}">${DOC_STATUS[doc.status]}</span><span class="spacer"></span>
        ${doc.hasFinal ? `<a class="btn primary" href="/api/admin/documents/${esc(doc.id)}/final.pdf">완료본 내려받기</a>` : ''}
        ${doc.status === 'sent' && allSigned && !doc.hasFinal ? '<button class="primary" id="finalize">완료본 다시 만들기</button>' : ''}
        ${doc.status === 'sent' ? '<button class="danger" id="cancel">요청 취소</button>' : ''}
      </div>
      <p class="muted">요청자 ${esc(doc.owner.name)} · 발송 ${when(doc.sent_at)} · 마감 ${when(doc.deadline)}
        ${doc.completed_at ? ` · 완료 ${when(doc.completed_at)}` : ''} · ${doc.order_mode === 'sequential' ? '차례로 서명' : '동시 서명'}</p>
      ${doc.message ? `<p>${esc(doc.message)}</p>` : ''}
      <p class="muted">원본 SHA-256 <span class="hash">${esc(doc.original_hash)}</span></p>
      ${doc.final_hash ? `<p class="muted">완료본 SHA-256 <span class="hash">${esc(doc.final_hash)}</span></p>` : ''}
    </div>
    <div class="card"><h2>서명자</h2><div style="overflow-x:auto"><table>
      <thead><tr><th>순서</th><th>이름</th><th>이메일</th><th>상태</th><th>서명 시각</th><th></th></tr></thead>
      <tbody>${doc.signers.map((s) => `<tr>
        <td>${s.ord}</td><td>${esc(s.name)}</td><td>${esc(s.email)}</td>
        <td><span class="badge ${esc(s.status)}">${SIGNER_STATUS[s.status]}</span>${s.decline_reason ? `<div class="muted">사유: ${esc(s.decline_reason)}</div>` : ''}</td>
        <td>${when(s.signed_at)}</td>
        <td>${doc.status === 'sent' && s.status === 'pending' ? `<button class="small" data-resend="${esc(s.id)}">링크 재발송</button>` : ''}</td>
      </tr>`).join('')}</tbody></table></div></div>
    <div class="card"><h2>처리 기록</h2><ul class="audit">${doc.audit.map((a) => `
      <li>${when(a.at)} · <b>${ACTION[a.action] || esc(a.action)}</b> · ${esc(nameOf(a.actor))}${a.ip ? ` · ${esc(a.ip)}` : ''}
        ${a.detail?.reason ? ` · 사유: ${esc(a.detail.reason)}` : ''}</li>`).join('')}</ul></div>
    <a href="#/">← 문서함으로</a>`;
  view.querySelectorAll('[data-resend]').forEach((b) => b.addEventListener('click', () => guard(async () => {
    if (!confirm('새 링크를 보냅니다. 이전 링크는 더 이상 쓸 수 없습니다.')) return;
    await api('POST', `/api/admin/documents/${doc.id}/resend/${b.dataset.resend}`);
    alert('재발송했습니다.'); route();
  })));
  $('#cancel')?.addEventListener('click', () => guard(async () => {
    if (!confirm('서명 요청을 취소할까요? 되돌릴 수 없습니다.')) return;
    await api('POST', `/api/admin/documents/${doc.id}/cancel`); route();
  }));
  $('#finalize')?.addEventListener('click', () => guard(async () => {
    await api('POST', `/api/admin/documents/${doc.id}/finalize`); route();
  }));
}

// ───────── 길 찾기 ─────────
async function route() {
  const h = location.hash || '#/';
  view.innerHTML = '<p class="muted">불러오는 중…</p>';
  await guard(async () => {
    if (h === '#/new') return showNew();
    const m = /^#\/doc\/([\w-]+)$/.exec(h);
    if (m) {
      const doc = await api('GET', `/api/admin/documents/${m[1]}`);
      return doc.status === 'draft' ? showEditor(doc) : showDetail(doc);
    }
    return showList();
  });
}

guard(async () => {
  const me = await api('GET', '/api/admin/me');
  $('#who').textContent = `${me.name}님`;
  $('#org').textContent = me.orgName;
  $('#logout').addEventListener('click', async () => { await api('POST', '/api/admin/logout'); location.href = '/login'; });
  window.addEventListener('hashchange', route);
  route();
});
