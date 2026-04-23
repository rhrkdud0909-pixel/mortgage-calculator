# 주택담보대출 계산기 배포 가이드

## 📁 폴더 구조
```
mortgage-app/
├── package.json        ← 프로젝트 설정
├── public/
│   └── index.html      ← HTML 템플릿
└── src/
    ├── index.js        ← React 시작점
    └── App.jsx         ← 계산기 본체 (여기가 핵심!)
```

---

## 🚀 배포 방법

### 방법 1: Vercel (URL 공유, 가장 쉬움)

1. **Node.js 설치** → https://nodejs.org (LTS 버전)
2. **이 폴더를 GitHub에 올리기**
   - github.com 가입 → New repository → 폴더 업로드
3. **Vercel 연동**
   - vercel.com 가입 (GitHub 로그인)
   - "Add New Project" → GitHub 저장소 선택 → Deploy
   - 끝! URL 자동 생성됨

---

### 방법 2: GitHub Pages (무료 도메인)

터미널(명령 프롬프트)에서 아래 순서로 실행:

```bash
# 1. 이 폴더로 이동
cd mortgage-app

# 2. 패키지 설치 (최초 1회)
npm install

# 3. package.json에 본인 GitHub 정보 추가
#    "homepage": "https://내아이디.github.io/mortgage-calculator"

# 4. GitHub에 push 후 배포
npm run deploy
```

---

### 방법 3: 로컬에서만 실행 (배포 없이 테스트)

```bash
cd mortgage-app
npm install
npm start
# → 브라우저에서 http://localhost:3000 자동 실행
```

---

## ❓ Node.js가 뭔가요?

JavaScript를 컴퓨터에서 실행할 수 있게 해주는 프로그램입니다.
https://nodejs.org 에서 "LTS" 버전 다운로드 → 설치하면 끝.

설치 확인:
```bash
node --version   # v18.xx.x 같은 숫자 나오면 성공
npm --version    # 9.x.x 같은 숫자 나오면 성공
```
