import path from 'node:path';

// .env 파일이 있으면 읽는다 (없으면 환경변수만 사용)
try { process.loadEnvFile(path.resolve(process.cwd(), '.env')); } catch { /* 파일 없음 */ }

const env = process.env;
const port = Number(env.PORT || 3000);

if (!/^[0-9a-f]{64}$/i.test(env.ENCRYPTION_KEY || '')) {
  console.error(
    'ENCRYPTION_KEY가 없거나 형식이 틀립니다. 64자리 16진수여야 합니다.\n' +
    '만드는 방법: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
  );
  process.exit(1);
}

export const config = {
  port,
  baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  dataDir: path.resolve(env.DATA_DIR || './data'),
  encryptionKey: Buffer.from(env.ENCRYPTION_KEY, 'hex'),
  orgName: env.ORG_NAME || '원광디지털대학교',
  trustProxy: env.TRUST_PROXY === '1',
  defaultDeadlineDays: Number(env.DEFAULT_DEADLINE_DAYS || 14),
  maxUploadMb: Number(env.MAX_UPLOAD_MB || 20),
  smtp: env.SMTP_HOST ? {
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || 587),
    secure: env.SMTP_SECURE === '1',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  } : null,
  mailFrom: env.MAIL_FROM || '전자서명 <no-reply@localhost>',
};

export const secureCookies = config.baseUrl.startsWith('https://');
