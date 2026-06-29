/* ===========================================================================
   Press Release Analyzer - Frontend
   =========================================================================== */
(() => {
  'use strict';

  /** @type {File[]} */
  const fileQueue = [];
  /** @type {Array<{fileName:string,author:string,date:string,title:string,summary:string,status:string,error?:string}>} */
  const results = [];

  // --- DOM ---------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const apiKeyInput = $('apiKey');
  const toggleKeyBtn = $('toggleKeyBtn');
  const healthBtn = $('healthBtn');
  const healthBadge = $('healthBadge');
  const dropzone = $('dropzone');
  const fileInput = $('fileInput');
  const fileList = $('fileList');
  const clearBtn = $('clearBtn');
  const analyzeBtn = $('analyzeBtn');
  const resultBody = $('resultBody');
  const resultMeta = $('resultMeta');
  const csvBtn = $('csvBtn');

  // --- 헬스 체크 ---------------------------------------------------------
  async function checkHealth() {
    healthBadge.className = 'status-pill';
    healthBadge.textContent = '상태 확인 중…';
    try {
      const r = await fetch('/api/health', { method: 'GET' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (j && j.ok) {
        healthBadge.classList.add('ok');
        healthBadge.textContent = '정상 · ' + (j.model || 'model');
        healthBadge.title = 'Bizrouter: ' + (j.bizrouter || '');
      } else {
        throw new Error('응답 이상');
      }
    } catch (e) {
      healthBadge.classList.add('err');
      healthBadge.textContent = '서버 연결 실패';
      healthBadge.title = e && e.message ? e.message : 'health check failed';
    }
  }
  healthBtn.addEventListener('click', checkHealth);
  checkHealth();

  // --- API Key 표시 토글 -------------------------------------------------
  toggleKeyBtn.addEventListener('click', () => {
    apiKeyInput.type = apiKeyInput.type === 'password' ? 'text' : 'password';
  });

  // --- 파일 선택/드래그앤드롭 --------------------------------------------
  function isPdf(f) { return f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')); }
  function fmtSize(b) {
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1024 / 1024).toFixed(2) + ' MB';
  }

  function addFiles(fileListLike) {
    for (const f of fileListLike) {
      if (!f) continue;
      if (fileQueue.length >= 20) {
        alert('한 번에 최대 20개까지 업로드할 수 있습니다.');
        break;
      }
      if (fileQueue.some(x => x.name === f.name && x.size === f.size)) continue;
      fileQueue.push(f);
    }
    renderFileList();
  }

  function renderFileList() {
    fileList.innerHTML = '';
    if (fileQueue.length === 0) {
      fileList.style.display = 'none';
      analyzeBtn.disabled = true;
      return;
    }
    fileList.style.display = 'grid';
    for (let i = 0; i < fileQueue.length; i++) {
      const f = fileQueue[i];
      const el = document.createElement('div');
      el.className = 'file-item' + (isPdf(f) ? '' : ' invalid');
      el.innerHTML =
        '<span class="fname" title="' + escapeHtml(f.name) + '">' +
          (isPdf(f) ? '📄' : '⚠️') + ' ' + escapeHtml(f.name) +
        '</span>' +
        '<span class="fmeta">' + fmtSize(f.size || 0) + '</span>' +
        '<button class="rm" type="button" data-idx="' + i + '" title="제거">✕</button>';
      fileList.appendChild(el);
    }
    fileList.querySelectorAll('.rm').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const idx = parseInt(e.currentTarget.getAttribute('data-idx'), 10);
        if (!Number.isNaN(idx)) {
          fileQueue.splice(idx, 1);
          renderFileList();
        }
      });
    });
    analyzeBtn.disabled = fileQueue.length === 0;
  }

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener('change', (e) => {
    if (e.target.files) addFiles(e.target.files);
  });

  ['dragenter', 'dragover'].forEach(ev => {
    dropzone.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dropzone.classList.add('drag'); });
  });
  ['dragleave', 'drop'].forEach(ev => {
    dropzone.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dropzone.classList.remove('drag'); });
  });
  dropzone.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    if (!dt) return;
    const pdfOnly = Array.from(dt.files || []).filter(isPdf);
    if (pdfOnly.length === 0) {
      alert('PDF 파일만 업로드 가능합니다.');
      return;
    }
    addFiles(pdfOnly);
  });

  clearBtn.addEventListener('click', () => { fileQueue.length = 0; renderFileList(); });

  // --- 분석 시작 --------------------------------------------------------
  analyzeBtn.addEventListener('click', analyzeAll);

  async function analyzeAll() {
    const apiKey = (apiKeyInput.value || '').trim();
    if (!apiKey) {
      alert('API Key를 먼저 입력해 주세요.');
      apiKeyInput.focus();
      return;
    }
    if (fileQueue.length === 0) {
      alert('업로드할 PDF가 없습니다.');
      return;
    }
    const pdfs = fileQueue.filter(isPdf);
    if (pdfs.length === 0) {
      alert('PDF 파일만 업로드 가능합니다.');
      return;
    }

    results.length = 0;
    for (const f of pdfs) {
      results.push({
        fileName: f.name,
        author: '확인 불가',
        date: '확인 불가',
        title: '확인 불가',
        summary: '확인 불가',
        status: 'pending',
      });
    }
    renderResults();

    analyzeBtn.disabled = true;
    csvBtn.disabled = true;

    const concurrency = 3;
    let cursor = 0;
    const workers = Array.from({ length: concurrency }, () => worker());

    async function worker() {
      while (cursor < pdfs.length) {
        const idx = cursor++;
        await analyzeOne(pdfs[idx], apiKey, idx);
      }
    }

    try {
      await Promise.all(workers);
    } finally {
      analyzeBtn.disabled = fileQueue.length === 0;
      csvBtn.disabled = results.length === 0;
      const errs = results.filter(r => r.status === 'error').length;
      resultMeta.textContent = '총 ' + results.length + '건 처리 완료' + (errs ? ' (오류 ' + errs + '건)' : '');
    }
  }

  async function analyzeOne(file, apiKey, idx) {
    results[idx].status = 'running';
    renderRow(idx);

    try {
      const fd = new FormData();
      fd.append('pdfs', file, file.name);
      const r = await fetch('/api/analyze-batch', {
        method: 'POST',
        headers: { 'x-api-key': apiKey },
        body: fd,
      });
      let j;
      try { j = await r.json(); } catch (_) { j = null; }
      if (!r.ok || !j || !j.ok) {
        const msg = (j && j.error) ? j.error : ('서버 오류 (' + r.status + ')');
        throw new Error(msg);
      }
      const data = j.results && j.results[0];
      if (!data) throw new Error('응답에 결과가 없습니다.');
      results[idx] = {
        fileName: file.name,
        author: data.author || '확인 불가',
        date: data.date || '확인 불가',
        title: data.title || '확인 불가',
        summary: data.summary || '확인 불가',
        status: data.status || 'done',
        error: data.error || null,
      };
    } catch (err) {
      results[idx].status = 'error';
      results[idx].error = err && err.message ? err.message : String(err);
      results[idx].summary = '분석 실패: ' + results[idx].error;
    }
    renderRow(idx);
  }

  // --- 결과 렌더링 -------------------------------------------------------
  function renderResults() {
    resultBody.innerHTML = '';
    if (results.length === 0) {
      resultBody.innerHTML = '<tr class="empty"><td colspan="7">아직 분석된 결과가 없습니다.</td></tr>';
      return;
    }
    results.forEach((_, i) => {
      const tr = document.createElement('tr');
      tr.id = 'row-' + i;
      resultBody.appendChild(tr);
      renderRow(i);
    });
  }

  function renderRow(i) {
    const r = results[i];
    const tr = document.getElementById('row-' + i);
    if (!tr) return;
    const badge = renderStatus(r);
    tr.innerHTML =
      '<td>' + (i + 1) + '</td>' +
      '<td>' + escapeHtml(r.fileName) + '</td>' +
      '<td>' + escapeHtml(r.author || '확인 불가') + '</td>' +
      '<td>' + escapeHtml(r.date || '확인 불가') + '</td>' +
      '<td>' + escapeHtml(r.title || '확인 불가') + '</td>' +
      '<td>' + escapeHtml(r.summary || '확인 불가') + '</td>' +
      '<td>' + badge + '</td>';
  }

  function renderStatus(r) {
    const s = r && r.status;
    switch (s) {
      case 'pending': return '<span class="badge pending">대기 중</span>';
      case 'running': return '<span class="badge running"><span class="spinner"></span>분석 중</span>';
      case 'done':    return '<span class="badge done">완료</span>';
      case 'partial': return '<span class="badge partial" title="텍스트 추출 실패 - 스캔 PDF 가능성">부분완료</span>';
      case 'error':   return '<span class="badge error" title="' + escapeHtml(r.error || '오류') + '">오류</span>';
      default:        return '<span class="badge pending">' + escapeHtml(String(s)) + '</span>';
    }
  }

  // --- CSV 다운로드 ------------------------------------------------------
  csvBtn.addEventListener('click', () => {
    if (results.length === 0) return;
    const headers = ['#', '파일명', '작성자', '보도일자', '제목', '내용 요약', '상태'];
    const rows = results.map((r, i) => [
      i + 1,
      r.fileName || '',
      r.author || '',
      r.date || '',
      r.title || '',
      r.summary || '',
      statusText(r.status),
    ]);
    const csv = [headers].concat(rows)
      .map(row => row.map(csvEscape).join(','))
      .join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = 'press-release-result-' + ts + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  function statusText(s) {
    return ({
      pending: '대기 중', running: '분석 중', done: '완료', partial: '부분완료', error: '오류',
    })[s] || s;
  }

  function csvEscape(v) {
    const s = String(v == null ? '' : v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  // --- 유틸: ASCII 코드로 안전한 HTML 이스케이프 -----------------------
  // '&'를 ASCII 코드 38 = String.fromCharCode(38)로 합성해 entity 자동 치환 우회
  const AMP = String.fromCharCode(38);
  const ESC_MAP = {
    [AMP + 'lt;']  : [AMP, 'lt;'],
    [AMP + 'gt;']  : [AMP, 'gt;'],
    [AMP + 'quot;']: [AMP, 'quot;'],
    [AMP + '#39;'] : [AMP, '#39;'],
    [AMP + 'amp;'] : [AMP, 'amp;'],
  };
  function escapeHtml(v) {
    let s = String(v == null ? '' : v);
    s = s.split(AMP + 'amp;').join(AMP + '#' + '38;'); // 더블치환 방지
    s = s.split('<').join(ESC_MAP[AMP + 'lt;'].join(''));
    s = s.split('>').join(ESC_MAP[AMP + 'gt;'].join(''));
    s = s.split('"').join(ESC_MAP[AMP + 'quot;'].join(''));
    s = s.split("'").join(ESC_MAP[AMP + '#39;'].join(''));
    s = s.split(AMP).join(ESC_MAP[AMP + 'amp;'].join(''));
    return s;
  }

  // 초기 빈 상태 렌더
  renderResults();
})();
