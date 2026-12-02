import { config } from './config.js';
import { createApp } from './app.js';

createApp().listen(config.port, () => {
  console.log(`전자서명 서버가 켜졌습니다: ${config.baseUrl} (포트 ${config.port})`);
  if (!config.smtp) console.log('SMTP 설정이 없어 메일은 data/outbox 폴더에 파일로만 남습니다.');
});
