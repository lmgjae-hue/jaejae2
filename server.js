/**
 * Press Release PDF Analyzer - Backend
 * ------------------------------------
 * 아키텍처: Client -> Express Server -> Bizrouter(API Gateway) -> MiniMax(minimax-m3)
 */

require('dotenv').config();

const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const axios = require('axios');

// pdf-parse는 디버그 코드가 index.js에 포함되어 있으므로 lib/pdf.js를 직접 require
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

// multer 설정: 메모리에 파일 보관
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
// PDF -> 텍스트 추출
// ---------------------------------------------------------------------------
async function extractPdfText(buffer) {
  try {
    const data = await pdfParse(buffer);
    const text = (data.text || '').trim();
    if (!text || text.length < 20) {
      return { ok: false, reason: '텍스트 추출 실패 (스캔 PDF 또는 이미지 기반 문서일 수 있음)' };
    }
    return { ok: true, text };
  } catch (err) {
    return { ok: false, reason: '텍스트 추출 실패 (' + (err.message || 'unknown') + ')' };
  }
}

// ---------------------------------------------------------------------------
// MiniMax 프롬프트
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = [
  '당신은 한국어 보도자료/뉴스레터/공문을 정확하게 분석하는 AI 어시스턴트입니다.',
  '사용자가 제공하는 문서 본문에서 다음 4가지 정보를 추출하여 반드시 순수한 JSON 한 개 객체만 출력하세요.',
  '마크다운, 설명, 주석, 코드블록(```)을 절대 포함하지 마세요.',
  '',
  'JSON 스키마:',
  '{',
  '  "author":  string,  // 작성자, 담당 부서, 발행 기관, 담당자 이름 등',
  '  "date":    string,  // 보도일자 / 배포일시 / 작성일 (원문에 있는 표기 그대로)',
  '  "title":   string,  // 보도자료 제목 (대제목, 헤드라인)',
  '  "summary": string   // 본문 핵심 내용 300자 이내 한국어 요약 (1~3문장)',
  '}',
  '',
  '규칙:',
  '1) 반드시 유효한 JSON 한 개 객체만 출력하세요. (앞뒤 공백/줄바꿈만 허용)',
  '2) 키는 위 4개만 사용하고 누락하지 마세요.',
  '3) 정보가 명시적으로 없거나 추론이 불가능한 필드는 빈 문자열("") 또는 "확인 불가"로 채우세요.',
  '4) summary는 한국어로 300자 이내, 핵심 사실 위주로 작성하세요. 추측성 표현은 피하세요.',
  '5) OCR/스캔본으로 보이는 텍스트라도 가능한 범위 내에서 정확하게 추출하세요.',
].join('\n');

// ---------------------------------------------------------------------------
// MiniMax 호출 (response_format 미지원 시 자동 폴백)
// ---------------------------------------------------------------------------
function safeJsonParse(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = String(raw == null ? '' : raw).trim();
  // 1차: 그대로
  try { return JSON.parse(text); } catch (_) {}
  // 2차: 코드블록 ```json ... ``` 제거
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try { return JSON.parse(cleaned); } catch (_) {}
  // 3차: 본문에서 첫 { ~ 마지막 } 구간 추출
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch (_) {}
  }
  return null;
}

async function callMiniMaxRaw(payload, headers) {
  return axios.post(BIZROUTER_URL, payload, {
    headers,
    timeout: 60_000,
    validateStatus: () => true,
  });
}

function extractContent(resp) {
  if (!resp || !resp.data) return null;
  const d = resp.data;
  return (
    d?.choices?.[0]?.message?.content ??
    d?.content?.[0]?.text ??
    d?.output_text ??
    null
  );
}

function normalizeFields(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const pick = (v) => {
    if (v == null) return '확인 불가';
    const s = String(v).trim();
    return s.length > 0 ? s : '확인 불가';
  };
  let summary = pick(parsed.summary);
  if (summary.length > 350) summary = summary.slice(0, 300) + '...';
  return {
    author: pick(parsed.author),
    date: pick(parsed.date),
    title: pick(parsed.title),
    summary,
  };
}

async function callMiniMax({ apiKey, documentText }) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + apiKey,
  };

  const trimmed = documentText.length > 12000
    ? documentText.slice(0, 12000) + '\n...(이하 생략)...'
    : documentText;

  const userContent =
    '아래 한국어 보도자료 본문에서 author/date/title/summary를 추출해 JSON으로만 답하세요.\n\n' +
    '=== 본문 시작 ===\n' + trimmed + '\n=== 본문 끝 ===';

  // 1차: JSON 모드 시도
  const primary = await callMiniMaxRaw({
    model: MINIMAX_MODEL,
    temperature: 0.1,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  }, headers);

  // 4xx/5xx 이고 "response_format 미지원" 류 메시지면 2차 호출 (파라미터 제거)
  const isFormatUnsupported = primary.status === 400 || primary.status === 422;
  let content = extractContent(primary);

  if (!content && isFormatUnsupported) {
    const fallback = await callMiniMaxRaw({
      model: MINIMAX_MODEL,
      temperature: 0.1,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
    }, headers);
    if (fallback.status >= 200 && fallback.status < 300) {
      content = extractContent(fallback);
    } else {
      const errText = typeof fallback.data === 'string' ? fallback.data : JSON.stringify(fallback.data);
      throw new Error('MiniMax API 오류 (' + fallback.status + '): ' + String(errText).slice(0, 300));
    }
  }

  if (primary.status < 200 || primary.status >= 300) {
    const errText = typeof primary.data === 'string' ? primary.data : JSON.stringify(primary.data);
    throw new Error('MiniMax API 오류 (' + primary.status + '): ' + String(errText).slice(0, 300));
  }
  if (!content) throw new Error('MiniMax 응답에 content가 없습니다.');

  const parsed = safeJsonParse(content);
  const normalized = normalizeFields(parsed);
  if (!normalized) {
    throw new Error('MiniMax 응답을 JSON 객체로 파싱하지 못했습니다. 원본: ' + String(content).slice(0, 200));
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// 단일 PDF 분석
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
    if (!apiKey) return res.status(400).json({ ok: false, error: 'API Key가 필요합니다.' });
    if (!req.file) return res.status(400).json({ ok: false, error: 'PDF 파일이 업로드되지 않았습니다.' });
    const result = await analyzeOne(req.file, apiKey);
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.post('/api/analyze-batch', upload.array('pdfs', 20), async (req, res) => {
  try {
    const apiKey = (req.header('x-api-key') || DEFAULT_API_KEY || '').trim();
    if (!apiKey) return res.status(400).json({ ok: false, error: 'API Key가 필요합니다.' });
    const files = req.files || [];
    if (files.length === 0) return res.status(400).json({ ok: false, error: 'PDF 파일이 업로드되지 않았습니다.' });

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
  console.log('[press-release-analyzer] http://localhost:' + PORT);
  console.log('  - Bizrouter: ' + BIZROUTER_URL);
  console.log('  - Model:     ' + MINIMAX_MODEL);
});
