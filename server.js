/**
 * Press Release PDF Analyzer - Backend
 * ------------------------------------
 * 아키텍처: Client -> Express Server -> Bizrouter(API Gateway) -> MiniMax(minimax-m3)
 *
 * 라우트:
 *   GET  /                  : 프론트엔드(index.html) 서빙
 *   GET  /static/*          : 정적 리소스
 *   POST /api/analyze       : 단일 PDF 분석 (multipart/form-data, field: pdf, header: x-api-key)
 *   POST /api/analyze-batch : 여러 PDF 일괄 분석 (multipart/form-data, field: pdfs)
 *   GET  /api/health        : 헬스 체크
 */

require('dotenv').config();

const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const axios = require('axios');

// pdf-parse는 내부적으로 디버그용 코드를 실행하므로, 인덱스가 아닌 lib/pdf.js를 직접 require
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const app = express();
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// 환경설정
// ---------------------------------------------------------------------------
const BIZROUTER_URL = process.env.BIZROUTER_URL || 'https://api.MiniMax.com/v1/chat/completions';
const MINIMAX_MODEL = process.env.MINIMAX_MODEL || 'minimax-m3';
const DEFAULT_API_KEY = process.env.MINIMAX_API_KEY || '';

// ---------------------------------------------------------------------------
// 미들웨어
// ---------------------------------------------------------------------------
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// multer 설정: 메모리에 파일 보관(디스크 쓰기 없이 바로 텍스트 추출)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // PDF당 최대 25MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname)) {
      cb(null, true);
    } else {
      cb(new Error('PDF 파일만 업로드 가능합니다.'));
    }
  },
});

// ---------------------------------------------------------------------------
// PDF -> 텍스트 추출 (스캔본/실패 시 graceful)
// ---------------------------------------------------------------------------
async function extractPdfText(buffer) {
  try {
    const data = await pdfParse(buffer);
    const text = (data.text || '').trim();
    if (!text || text.length < 20) {
      // 텍스트가 거의 없으면 스캔본일 가능성
      return { ok: false, reason: '텍스트 추출 실패 (스캔 PDF 또는 이미지 기반 문서일 수 있음)' };
    }
    return { ok: true, text };
  } catch (err) {
    return { ok: false, reason: '텍스트 추출 실패 (' + (err.message || 'unknown') + ')' };
  }
}

// ---------------------------------------------------------------------------
// MiniMax 프롬프트 (System Prompt)
// - 출력은 반드시 JSON
// - 키: author, date, title, summary
// - 정보가 없으면 빈 문자열 또는 "확인 불가"
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = `당신은 한국어 보도자료/뉴스레터/공문을 정확하게 분석하는 AI 어시스턴트입니다.
사용자가 제공하는 문서 본문에서 다음 4가지 정보를 추출하여 **반드시 순수한 JSON 한 개 객체**만 출력하세요. 마크다운, 설명, 주석, 코드블록(\`\`\`)을 절대 포함하지 마세요.

JSON 스키마:
{
  "author":  string,  // 작성자, 담당 부서, 발행 기관, 담당자 이름 등
  "date":    string,  // 보도일자 / 배포일시 / 작성일 (원문에 있는 표기 그대로, 예: "2025-11-12", "2025년 11월 12일")
  "title":   string,  // 보도자료 제목 (대제목, 헤드라인)
  "summary": string   // 본문 핵심 내용 300자 이내 한국어 요약 (1~3문장)
}

규칙:
1. 반드시 유효한 JSON 한 개 객체만 출력하세요. (앞뒤 공백/줄바꿈만 허용)
2. 키는 위 4개만 사용하고 누락하지 마세요.
3. 정보가 명시적으로 없거나 추론이 불가능한 필드는 빈 문자열("") 또는 "확인 불가"로 채우세요.
4. summary는 한국어로 300자 이내, 핵심 사실 위주로 작성하세요. 추측성 표현은 피하세요.
5. OCR/스캔본으로 보이는 텍스트라도 가능한 범위 내에서 정확하게 추출하세요.`;

// ---------------------------------------------------------------------------
// Bizrouter -> MiniMax 호출
// ---------------------------------------------------------------------------
async function callMiniMax({ apiKey, documentText }) {
  const url = BIZROUTER_URL;
  const model = MINIMAX_MODEL;

  // 본문이 너무 길면 모델 컨텍스트 보호를 위해 자름 (대략 12,000자)
  const trimmed = documentText.length > 12000
    ? documentText.slice(0, 12000) + '\n...(이하 생략)...'
    : documentText;

  const payload = {
    model,
    temperature: 0.1,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: '아래 한국어 보도자료 본문에서 author/date/title/summary를 추출해 JSON으로만 답하세요.\n\n' +
          '=== 본문 시작 ===\n' + trimmed + '\n=== 본문 끝 ===',
      },
    ],
  };

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };

  const resp = await axios.post(url, payload, {
    headers,
    timeout: 60_000,
    validateStatus: () => true, // 모든 status를 받아 직접 처리
  });

  if (resp.status < 200 || resp.status >= 300) {
    const errText = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
    throw new Error(`MiniMax API 오류 (${resp.status}): ${errText.slice(0, 300)}`);
  }

  // OpenAI 호환 응답 가정
  const content = resp.data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('MiniMax 응답에 content가 없습니다.');
  }

  // JSON 파싱 시도
  let parsed;
  try {
    parsed = typeof content === 'string' ? JSON.parse(content) : content;
  } catch (e) {
    // 혹시 코드블록으로 감싸졌으면 제거 후 재시도
    const cleaned = String(content)
      .replace(/^\s*```(?:json)?/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    parsed = JSON.parse(cleaned);
  }

  return {
    author: (parsed.author ?? '확인 불가').toString().trim() || '확인 불가',
    date: (parsed.date ?? '확인 불가').toString().trim() || '확인 불가',
    title: (parsed.title ?? '확인 불가').toString().trim() || '확인 불가',
    summary: (parsed.summary ?? '확인 불가').toString().trim() || '확인 불가',
  };
}

// ---------------------------------------------------------------------------
// 단일 PDF 분석 핸들러
// ---------------------------------------------------------------------------
async function analyzeOne(file, apiKey) {
  const result = {
    fileName: file.originalname,
    size: file.size,
    author: '확인 불가',
    date: '확인 불가',
    title: '확인 불가',
    summary: '확인 불가',
    status: 'pending',
    error: null,
  };

  try {
    const ext = await extractPdfText(file.buffer);
    if (!ext.ok) {
      result.status = 'partial';
      result.error = ext.reason;
      // 텍스트가 없어도 행은 보여주되 summary만 사유로 채움
      result.summary = '텍스트 추출 실패 (스캔 PDF 가능성)';
      return result;
    }

    const data = await callMiniMax({ apiKey, documentText: ext.text });
    result.author = data.author;
    result.date = data.date;
    result.title = data.title;
    result.summary = data.summary;
    result.status = 'done';
    return result;
  } catch (err) {
    result.status = 'error';
    result.error = err.message || String(err);
    return result;
  }
}

// ---------------------------------------------------------------------------
// 라우트
// ---------------------------------------------------------------------------
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    bizrouter: BIZROUTER_URL,
    model: MINIMAX_MODEL,
    time: new Date().toISOString(),
  });
});

app.post('/api/analyze', upload.single('pdf'), async (req, res) => {
  try {
    const apiKey = (req.header('x-api-key') || DEFAULT_API_KEY || '').trim();
    if (!apiKey) {
      return res.status(400).json({ ok: false, error: 'API Key가 필요합니다.' });
    }
    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'PDF 파일이 업로드되지 않았습니다.' });
    }
    const result = await analyzeOne(req.file, apiKey);
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.post('/api/analyze-batch', upload.array('pdfs', 20), async (req, res) => {
  try {
    const apiKey = (req.header('x-api-key') || DEFAULT_API_KEY || '').trim();
    if (!apiKey) {
      return res.status(400).json({ ok: false, error: 'API Key가 필요합니다.' });
    }
    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ ok: false, error: 'PDF 파일이 업로드되지 않았습니다.' });
    }

    // 동시 호출 제한(권장: 3~5)으로 안정성 확보
    const concurrency = 3;
    const results = new Array(files.length);
    let cursor = 0;
    async function worker() {
      while (cursor < files.length) {
        const idx = cursor++;
        results[idx] = await analyzeOne(files[idx], apiKey);
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker));
    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

// multer 에러 핸들러
app.use((err, req, res, next) => {
  if (err) {
    res.status(400).json({ ok: false, error: err.message || '업로드 처리 중 오류' });
  } else {
    next();
  }
});

app.listen(PORT, () => {
  console.log(`[press-release-analyzer] http://localhost:${PORT}`);
  console.log(`  - Bizrouter: ${BIZROUTER_URL}`);
  console.log(`  - Model:     ${MINIMAX_MODEL}`);
});
