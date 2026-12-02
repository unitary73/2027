# 원광디지털대학교 전자서명 (모두싸인형, 자체 운영)

한 달 10건 안팎의 학내 문서(회의록, 계약서, 동의서 등)를 온라인으로 서명받는 작은 프로그램입니다.
서버 한 대(월 1~2만 원대 VPS)에서 돌아가며, 외부 유료 서비스 없이 운영할 수 있습니다.

## 할 수 있는 일

| 단계 | 내용 |
|---|---|
| 문서 올리기 | 관리자가 PDF를 올린다. 한글(HWP) 문서는 "PDF로 저장" 후 올린다 |
| 서명 칸 놓기 | 문서 위를 눌러 서명·이름·날짜·글자 칸을 놓고, 끌어서 옮기고 크기를 바꾼다 |
| 서명 요청 | 서명자(최대 20명)에게 메일로 1회용 링크를 보낸다. 동시 서명 또는 차례로 서명 |
| 본인 확인 | 서명자는 링크를 연 뒤 이메일로 받은 6자리 인증번호를 넣는다 |
| 서명 | 휴대폰·PC 어디서든 손가락이나 마우스로 서명한다. 거절하면 사유가 요청자에게 간다 |
| 완료 | 모든 서명이 끝나면 서명을 얹은 PDF + **감사추적인증서** 한 쪽을 만들어 전원에게 메일로 보낸다 |
| 진위 확인 | `/verify` 화면에 완료본 PDF를 넣으면 고쳐지지 않은 진본인지 바로 알려 준다 |

## 증거를 남기는 방법

- **문서 고유값(SHA-256)**: 원본과 완료본의 고유값을 저장한다. 한 글자만 바뀌어도 값이 달라진다.
- **감사 기록 사슬**: 링크 열람, 인증번호 발송·성공·실패, 서명, 거절까지 시각·IP·기기 정보를 남긴다.
  각 기록은 앞 기록의 고유값을 이어 붙여 저장하므로 중간을 고치면 드러난다. 데이터베이스에서도 수정·삭제를 막아 두었다.
  관리자 화면의 **감사 기록 무결성 확인** 단추로 언제든 점검할 수 있다.
- **파일 암호화**: 올린 PDF와 서명 그림은 AES-256으로 암호화해 저장한다.
- **링크 보호**: 서명 링크와 인증번호는 원래 값을 저장하지 않고 고유값만 저장한다. 인증번호는 10분 유효, 5번 틀리면 다시 받아야 한다.

## 서버에 설치하기 (Ubuntu 24.04 기준)

전산 담당자가 한 번만 하면 됩니다. 30분 정도 걸립니다.

```bash
# 1) Node.js 22 설치
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
sudo apt-get install -y nodejs nginx sqlite3 certbot python3-certbot-nginx

# 2) 프로그램 놓기
sudo useradd --system --home /opt/esign esign
sudo mkdir -p /opt/esign && sudo chown esign: /opt/esign
# 이 esign 폴더의 내용을 /opt/esign 으로 복사한 뒤
cd /opt/esign
sudo -u esign npm ci --omit=dev

# 3) 설정 파일
sudo -u esign cp .env.example .env
sudo -u esign nano .env        # BASE_URL, ENCRYPTION_KEY, SMTP 값을 채운다

# 4) 관리자 계정 (처장님, 담당자)
sudo -u esign npm run create-admin -- 이메일@wdu.ac.kr "이름" 비밀번호10자이상

# 5) 자동 실행
sudo cp deploy/esign.service /etc/systemd/system/
sudo systemctl enable --now esign

# 6) 웹 주소와 https
sudo cp deploy/nginx.conf /etc/nginx/sites-available/esign   # 도메인 이름 고치기
sudo ln -s /etc/nginx/sites-available/esign /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d sign.도메인

# 7) 매일 백업
sudo crontab -e   # 30 3 * * * /opt/esign/scripts/backup.sh
```

이제 `https://sign.도메인/admin` 으로 들어가 로그인합니다.

### 꼭 지킬 것

- **`ENCRYPTION_KEY`는 잃어버리면 저장된 문서를 영영 못 엽니다.** 만든 뒤 따로 안전한 곳(금고, 비밀번호 관리기)에 적어 두세요.
- 백업은 `data/` 폴더 전체와 `.env`입니다. 백업 파일은 서버 밖(학교 NAS 등)에도 한 부 옮겨 두세요.
- 메일 설정(SMTP)이 비어 있으면 메일이 실제로 나가지 않고 `data/outbox`에 파일로만 쌓입니다. 시험할 때만 이렇게 쓰세요.
- 비밀번호를 잊으면 같은 명령(`npm run create-admin -- 이메일 "이름" 새비밀번호`)으로 바꿉니다.

## 쓰는 법

1. **관리자** `/admin` → **+ 새 서명 요청** → PDF 올리기
2. 제목·남길 말·마감일 → 서명자 이름과 이메일 → 서명 순서 고르기
3. "누구의 칸인가요?"에서 서명자를 고르고, "서명/이름/날짜/글자" 중 하나를 고른 뒤 문서 위를 누른다
4. **서명 요청 보내기** → 서명자에게 메일이 간다
5. 문서함에서 진행 상황을 본다. 메일을 못 받았다는 서명자에게는 **링크 재발송**
6. 모두 서명하면 완료본이 메일로 오고, 문서 화면에서 **완료본 내려받기**도 된다

## 개발자용

```bash
npm install
cp .env.example .env   # ENCRYPTION_KEY 만 채우고 BASE_URL 은 http://localhost:3000
npm run create-admin -- admin@example.com "관리자" test-password-1
npm start              # http://localhost:3000/admin
npm test               # 업로드부터 완료본·진위 확인까지 전체 흐름 시험
```

구성: Node.js 22 (내장 SQLite) · Express · pdf-lib (완료본 만들기) · PDF.js (화면에 PDF 그리기) · 나눔고딕 글꼴 (인증서 한글)

| 폴더 | 내용 |
|---|---|
| `src/app.js` | 모든 주소(API)와 처리 흐름 |
| `src/pdf.js` | 완료본 PDF와 감사추적인증서 만들기 |
| `src/audit.js` | 감사 기록 사슬 |
| `public/` | 관리자·서명자·진위 확인 화면 |
| `deploy/` | 서버 자동 실행(systemd), nginx 설정 |

## 지금은 없는 것 (필요하면 추가)

- 휴대폰·카카오·PASS 본인인증 (건당 수수료가 있는 외부 서비스 연동 필요)
- 기관 인증서로 하는 PDF 전자서명(PAdES)과 공인 시점확인(TSA). 지금은 고유값과 감사 기록으로 증명합니다
- 회전된 쪽이 있는 PDF는 받지 않습니다("PDF로 인쇄"로 다시 저장하면 됨)
- 템플릿 저장, 대량 발송, 자동 리마인드 메일
