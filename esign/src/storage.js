import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { encrypt, decrypt, newId } from './crypto.js';

const dir = path.join(config.dataDir, 'files');
const ID = /^[0-9a-f-]{36}$/;

// 파일은 모두 암호화해서 data/files 아래에 둔다
export function saveFile(buf) {
  const id = newId();
  fs.writeFileSync(path.join(dir, `${id}.bin`), encrypt(buf), { mode: 0o600 });
  return id;
}

export function readFile(id) {
  if (!ID.test(id)) throw new Error('bad file id');
  return decrypt(fs.readFileSync(path.join(dir, `${id}.bin`)));
}

export function removeFile(id) {
  if (!id || !ID.test(id)) return;
  fs.unlinkSync(path.join(dir, `${id}.bin`));
}
