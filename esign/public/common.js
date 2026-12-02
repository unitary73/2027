export const $ = (sel, el = document) => el.querySelector(sel);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export async function api(method, url, body, headers = {}) {
  const opts = { method, headers: { 'X-Requested-With': 'esign', ...headers }, credentials: 'same-origin' };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || '요청을 처리하지 못했습니다.'), { status: res.status });
  return data;
}

const fmt = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' });
export const when = (iso) => (iso ? fmt.format(new Date(iso)) : '-');
export const dateOnly = (iso) => (iso ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(iso)) : '');

export const DOC_STATUS = { draft: '작성중', sent: '서명 진행중', completed: '완료', declined: '거절됨', canceled: '취소됨', expired: '기한 만료' };
export const SIGNER_STATUS = { waiting: '순서 대기', pending: '서명 대기', signed: '서명함', declined: '거절함' };
export const FIELD_LABEL = { signature: '서명', name: '이름', date: '날짜', text: '글자' };
export const COLORS = ['#2563eb', '#db2777', '#16a34a', '#ea580c', '#7c3aed', '#0891b2', '#b45309', '#4d7c0f'];
export const ACTION = {
  created: '문서 생성', sent: '서명 요청 발송', invite_sent: '서명 요청 메일 발송', link_resent: '서명 링크 재발송',
  viewed: '서명 링크 열람', otp_sent: '인증번호 발송', otp_failed: '인증번호 틀림', otp_verified: '본인 인증 완료',
  document_viewed: '문서 열람', signed: '서명 완료', declined: '서명 거절', completed: '모든 서명 완료',
  canceled: '요청 취소', expired: '기한 만료', finalize_failed: '완료본 생성 실패',
};
