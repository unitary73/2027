import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config } from './config.js';

const transport = config.smtp ? nodemailer.createTransport(config.smtp) : null;
const outbox = path.join(config.dataDir, 'outbox');

// SMTP 설정이 없으면 data/outbox 폴더에 메일 내용을 파일로 남긴다(시험용)
export async function sendMail({ to, subject, text, attachments }) {
  if (transport) {
    await transport.sendMail({ from: config.mailFrom, to, subject, text, attachments });
    return;
  }
  fs.mkdirSync(outbox, { recursive: true });
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  fs.writeFileSync(path.join(outbox, name), JSON.stringify({
    to, subject, text, attachments: (attachments || []).map((a) => a.filename),
  }, null, 2));
  console.log(`[메일-시험모드] ${to} / ${subject}`);
}
