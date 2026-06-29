# Press Release PDF Analyzer

여러 개의 PDF 보도자료를 업로드하면, **MiniMax `minimax-m3`** 모델이 자동으로 다음 4개 필드를 추출해 표(Table) 형태로 보여주는 웹 애플리케이션입니다.

- 작성자 (author)
- 보도일자 (date)
- 제목 (title)
- 내용 요약 (summary, 300자 이내)

결과는 화면의 표로 출력되며 **CSV로 다운로드**할 수 있습니다.

## 아키텍처

```
[Client]  ──(PDF + x-api-key)──▶  [Express Server]
                                       │
                                       ▼
                              [Bizrouter / API Gateway]
                                       │
                                       ▼
                              [MiniMax · minimax-m3]
```

## 프로젝트 구조

```
jaejae2/
├─ server.js              # Express 백엔드 (PDF 추출 + MiniMax 호출)
├─ package.json
├─ .env.example           # 환경변수 예시
├─ public/
│  ├─ index.html          # 프론트엔드 HTML
│  ├─ style.css           # UI 스타일
│  └─ app.js              # 프론트엔드 로직 (드래그앤드롭, 테이블, CSV)
└─ PROMPT_TIPS.md         # MiniMax minimax-m3 프롬프트 디자인 팁
```

## 설치 & 실행

```bash
# 1) 의존성 설치
npm install

# 2) 환경변수 설정
copy .env.example .env   # (Windows)
# 또는
cp .env.example .env     # (macOS / Linux)

# .env 파일을 열어 BIZROUTER_URL, MINIMAX_MODEL, (선택)MINIMAX_API_KEY를 설정

# 3) 실행
npm start
# 또는 개발 모드 (nodemon)
npm run dev
```

브라우저에서 <http://localhost:3000> 에 접속합니다.

## 환경변수 (.env)

| 키 | 설명 | 기본값 |
| --- | --- | --- |
| `BIZROUTER_URL` | Bizrouter(또는 MiniMax 게이트웨이) 엔드포인트 | `https://api.MiniMax.com/v1/chat/completions` |
| `MINIMAX_MODEL` | 사용할 모델명 | `minimax-m3` |
| `MINIMAX_API_KEY` | (선택) 서버 측 기본 API Key. 미설정 시 클라이언트가 키를 전달해야 함 | `` |
| `PORT` | 서버 포트 | `3000` |

## API

### `GET /api/health`
서버와 MiniMax 게이트웨이 응답 점검.
```json
{ "ok": true, "bizrouter": "...", "model": "minimax-m3", "time": "..." }
```

### `POST /api/analyze`
단일 PDF 분석.  
- Header: `x-api-key: <MiniMax API Key>`  
- Body (multipart/form-data): `pdf=<file>`

### `POST /api/analyze-batch`
여러 PDF 일괄 분석(권장).  
- Header: `x-api-key: <MiniMax API Key>`  
- Body (multipart/form-data): `pdfs=<file1>` `pdfs=<file2>` … (최대 20개)

응답 예시:
```json
{
  "ok": true,
  "results": [
    {
      "fileName": "press-2025-11-12.pdf",
      "size": 1234567,
      "author": "마케팅팀 김민지 대리",
      "date": "2025-11-12",
      "title": "신규 서비스 출시 안내",
      "summary": "회사가 신규 서비스를 11월 12일자로 공식 론칭한다. ...",
      "status": "done"
    }
  ]
}
```

## 예외 처리

| 상황 | 동작 |
| --- | --- |
| API Key 미입력 | 클라이언트에서 경고 + 서버에서 400 응답 |
| PDF가 아닌 파일 | multer 필터에서 거부 + 클라이언트에서 시각적 표시 |
| 스캔/이미지 PDF | "텍스트 추출 실패" 결과로 우아하게 넘어감 (`status: partial`) |
| MiniMax API 오류 | 해당 행만 `status: error`로 표시, 다른 행은 계속 처리 |

## 프롬프트 디자인 팁

자세한 내용은 [`PROMPT_TIPS.md`](./PROMPT_TIPS.md) 참고. 핵심은:
1. `response_format: { type: "json_object" }` + 낮은 `temperature(0.1)`
2. System Prompt에 스키마·부재 시 폴백·OCR 가이드 명시
3. 본문은 12,000자 단위로 chunking + 동시성 3으로 rate limit 보호
