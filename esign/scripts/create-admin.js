// 관리자 계정 만들기 / 비밀번호 바꾸기
// 사용법: npm run create-admin -- 이메일 "이름" 비밀번호
import { db, nowIso } from '../src/db.js';
import { hashPassword } from '../src/crypto.js';

const [email, name, password] = process.argv.slice(2);
if (!email || !name || !password) {
  console.log('사용법: npm run create-admin -- 이메일 "이름" 비밀번호');
  process.exit(1);
}
if (password.length < 10) {
  console.log('비밀번호는 10자 이상으로 해 주세요.');
  process.exit(1);
}
const e = email.trim().toLowerCase();
const existing = db.prepare('SELECT id FROM admins WHERE email = ?').get(e);
if (existing) {
  db.prepare('UPDATE admins SET name = ?, pw_hash = ? WHERE id = ?').run(name, hashPassword(password), existing.id);
  db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(existing.id);
  console.log(`${e} 계정의 비밀번호를 바꿨습니다.`);
} else {
  db.prepare('INSERT INTO admins (email, name, pw_hash, created_at) VALUES (?, ?, ?, ?)').run(e, name, hashPassword(password), nowIso());
  console.log(`관리자 ${name} (${e}) 계정을 만들었습니다.`);
}
