/* 바코드 스캐너 PWA — 앱 로직
 * - Android Chrome 내장 BarcodeDetector 우선, 미지원 시 저장소에 포함된 ZXing(오프라인 번들)으로 폴백
 * - 카메라 영상은 기기 밖으로 나가지 않음. 설정·테마만 localStorage에 저장하고, 스캔 기록은 앱을 연 동안 메모리에만 둔다.
 */
(() => {
  'use strict';

  const SETTINGS_KEY = 'barcodeScanner.settings.v1';
  // 화면 테마 5종(소슴·시스템·라이트·다크·밤하늘) — Celestial Lotto 본 프로그램과 같은 순서
  // v11: 새 키(barcodeScanner.theme.v2)로 전환 — 이전 v1에 저장된 라이트·시스템 값은 읽지 않는다.
  const THEME_KEY = 'barcodeScanner.theme.v2';
  const THEME_VALUES = ['soseum', 'system', 'light', 'dark', 'cosmic']; // v13: 기본 소슴 그대로
  const THEME_COLORS = { light: '#FFFFFF', dark: '#14181D', soseum: '#EEF3F0', cosmic: '#0B1020' };
  const COOLDOWN_MS = 2000;          // 같은 번호 연속 중복 방지 쿨다운
  const EMPTY_FRAME_RESET_MS = 700;  // 이 시간 이상 프레임에서 사라져야 같은 번호를 다시 인식
  const MAX_HISTORY = 500;
  const DEFAULT_IDLE_MSG = '‘카메라 시작’을 누르면 바코드를 자동으로 인식합니다';
  // 호출한 앱으로 돌아가는 링크(?return=)는 pickle:// 스킴만 허용한다(오픈 리다이렉트·XSS 차단)
  const RETURN_URL_RE = /^pickle:\/\/[a-zA-Z0-9._~:\/?#\[\]@!$&'()*+,;=-]+$/;
  // [복사하고 돌아가기] 안내 문구
  const COPY_AND_RETURN_MSG = '복사 완료 · 피클 앱으로 이동 중 (이 창은 닫으셔도 됩니다)';

  const FORMAT_LABELS = {
    ean_13: 'EAN-13', ean_8: 'EAN-8', upc_a: 'UPC-A', upc_e: 'UPC-E',
    code_128: 'Code 128', code_39: 'Code 39', code_93: 'Code 93', itf: 'ITF',
    qr_code: 'QR Code', data_matrix: 'DataMatrix', pdf417: 'PDF417', aztec: 'Aztec', codabar: 'Codabar',
    unknown: '알 수 없음'
  };

  const FMT_KEY_MAP = {
    EAN13: 'ean_13', EAN_13: 'ean_13', EAN8: 'ean_8', EAN_8: 'ean_8',
    UPCA: 'upc_a', UPC_A: 'upc_a', UPCE: 'upc_e', UPC_E: 'upc_e',
    CODE128: 'code_128', CODE_128: 'code_128', CODE39: 'code_39', CODE_39: 'code_39',
    CODE93: 'code_93', CODE_93: 'code_93', ITF: 'itf',
    QRCODE: 'qr_code', QR_CODE: 'qr_code', DATAMATRIX: 'data_matrix', DATA_MATRIX: 'data_matrix',
    PDF417: 'pdf417', PDF_417: 'pdf417', AZTEC: 'aztec', CODABAR: 'codabar'
  };

  const WANTED_NATIVE_FORMATS = [
    'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf',
    'qr_code', 'data_matrix', 'pdf417', 'aztec', 'codabar'
  ];

  const $ = (id) => document.getElementById(id);

  const els = {
    engineBadge: $('engineBadge'),
    btnInstall: $('btnInstall'),
    viewport: $('viewport'),
    video: $('video'),
    viewportMsg: $('viewportMsg'),
    viewportMsgText: $('viewportMsgText'),
    btnStart: $('btnStart'),
    btnStop: $('btnStop'),
    btnTorch: $('btnTorch'),
    fileCamera: $('fileCamera'),
    fileGallery: $('fileGallery'),
    chkContinuous: $('chkContinuous'),
    chkBeep: $('chkBeep'),
    chkAutoCopy: $('chkAutoCopy'),
    scanHint: $('scanHint'),
    resultCard: $('resultCard'),
    resultCode: $('resultCode'),
    resultLotto: $('resultLotto'),
    btnToggleRaw: $('btnToggleRaw'),
    resultRaw: $('resultRaw'),
    resultRawText: $('resultRawText'),
    resultFormat: $('resultFormat'),
    resultTime: $('resultTime'),
    resultNote: $('resultNote'),
    resultThumb: $('resultThumb'),
    btnCopy: $('btnCopy'),
    btnSavePhoto: $('btnSavePhoto'),
    btnResume: $('btnResume'),
    btnReturn: $('btnReturn'),
    historyCount: $('historyCount'),
    btnCopyAll: $('btnCopyAll'),
    btnShareAll: $('btnShareAll'),
    btnReturnBulk: $('btnReturnBulk'),
    btnExport: $('btnExport'),
    btnClear: $('btnClear'),
    clearConfirm: $('clearConfirm'),
    btnClearYes: $('btnClearYes'),
    btnClearNo: $('btnClearNo'),
    historySummary: $('historySummary'),
    historyList: $('historyList'),
    historyEmpty: $('historyEmpty'),
    themeHelpBtn: $('btnThemeHelp'),
    themeHelpDialog: $('themeHelpDialog'),
    themeHelpClose: $('btnThemeHelpClose'),
    themeHelpX: $('btnThemeHelpX'),
    toast: $('toast')
  };

  // ---------- 상태 ----------
  // v11: 스캔 기록은 앱을 연 동안(메모리)만 유지한다. 앱을 새로 열면 이전에 인식했던 바코드가
  //      화면에 남지 않고 빈 상태(인식 대기)로 시작한다. (이전 localStorage 기록은 읽지도 지우지도 않는다)
  let history = [];
  let settings = loadSettings(); // { continuous: true, beep: true, autoCopy: true }
  let theme = loadTheme();       // 'soseum' | 'system' | 'light' | 'dark' | 'cosmic' (화면 테마, localStorage에 저장)

  let engineMode = 'none';      // 'native' | 'zxing' | 'none'
  let nativeDetector = null;
  let zxReader = null;
  let zxHints = null;

  let running = false;
  let stream = null;
  let videoTrack = null;
  let torchOn = false;
  let loopTimer = null;
  let loopGen = 0;
  let frameBusy = false;

  let heldCode = null;           // 지금 카메라 화면에 계속 잡혀 있는 번호
  let lastFrameDetectedAt = 0;
  let lastAccepted = { code: null, ts: 0 };
  let lastResult = null;         // { code, format, ts }
  let resultRawOpen = false;     // 마지막 결과 카드의 '원문 보기' 펼침 상태 (새 인식·새 기록마다 접힘)
  let lastCapture = null;        // { blob, url, ts } — 인식 순간 이미지, 메모리에 마지막 1장만 유지
  let captureSeq = 0;

  let audioCtx = null;
  let toastTimer = null;
  let resultNoteTimer = null;
  let flashTimer = null;
  let memoPersistTimer = null;
  let deferredInstallPrompt = null;
  let returnHref = null;          // ?return=pickle://... 검증을 통과한 복귀 주소
  let returnBusy = false;         // [복사하고 돌아가기] 처리 중 중복 클릭 방지

  const zxCanvas = document.createElement('canvas');
  const zxCtx = zxCanvas.getContext('2d', { willReadFrequently: true });

  // ---------- 유틸 ----------
  const pad2 = (n) => String(n).padStart(2, '0');

  function fmtDateTime(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function fileStamp(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  }

  function normFmt(fmt) {
    if (fmt == null) return 'unknown';
    const up = String(fmt).toUpperCase().replace(/[\s-]/g, '_');
    if (FMT_KEY_MAP[up]) return FMT_KEY_MAP[up];
    const compact = String(fmt).toUpperCase().replace(/[\s_-]/g, '');
    if (FMT_KEY_MAP[compact]) return FMT_KEY_MAP[compact];
    return String(fmt).toLowerCase();
  }

  function formatLabel(fmt) {
    const key = normFmt(fmt);
    return FORMAT_LABELS[key] || String(fmt || 'unknown').toUpperCase();
  }

  function zxFormatName(value) {
    if (typeof value === 'string') return value;
    const BF = window.ZXing && ZXing.BarcodeFormat;
    if (BF && typeof BF[value] === 'string') return BF[value];
    return String(value);
  }

  // ZXing은 UPC-A를 EAN-13(앞자리 0)으로 읽는 경우가 많아 12자리 UPC-A로 정규화
  function normalizeZxResult(text, fmtName) {
    let code = String(text == null ? '' : text).trim();
    const up = String(fmtName || '').toUpperCase();
    if ((up === 'EAN_13' || up === 'EAN13') && /^0\d{12}$/.test(code)) {
      return { text: code.slice(1), format: 'upc_a' };
    }
    return { text: code, format: normFmt(fmtName) };
  }

  function genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function showToast(msg, ms = 2200) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), ms);
  }

  // ---------- 저장 ----------
  function loadSettings() {
    const defaults = { continuous: true, beep: true, autoCopy: true };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return defaults;
      const s = JSON.parse(raw);
      return {
        continuous: s && typeof s.continuous === 'boolean' ? s.continuous : true,
        beep: s && typeof s.beep === 'boolean' ? s.beep : true,
        autoCopy: s && typeof s.autoCopy === 'boolean' ? s.autoCopy : true
      };
    } catch (e) {
      return defaults;
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) { /* 저장 실패는 무시 */ }
  }

  // ---------- 화면 테마 ----------
  function loadTheme() {
    try {
      const v = localStorage.getItem(THEME_KEY);
      if (THEME_VALUES.includes(v)) return v;
    } catch (e) { /* 무시 */ }
    return 'soseum';
  }

  function saveTheme() {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch (e) { /* 저장 실패는 무시 */ }
  }

  function systemPrefersDark() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) {
      return false;
    }
  }

  function effectiveTheme() {
    if (theme === 'light' || theme === 'dark' || theme === 'soseum' || theme === 'cosmic') return theme;
    return systemPrefersDark() ? 'dark' : 'light';
  }

  // html[data-theme]는 '시스템'이 아닌 테마를 고를 때만 붙이고, '시스템'이면 떼어
  // CSS의 @media (prefers-color-scheme: dark)를 그대로 따르게 한다.
  function applyTheme() {
    const root = document.documentElement;
    if (theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', theme);
    const effective = effectiveTheme();
    const meta = document.getElementById('themeColor');
    if (meta) meta.setAttribute('content', THEME_COLORS[effective] || '#EEF3F0');
    /* v12: 삼성 인터넷 '웹페이지 강제 다크 모드'가 흰 배경 테마를 검게 반전시키지 않도록
       테마에 맞는 color-scheme을 meta와 html에 반영한다(밝은 테마 = only light, 어두운 테마 = dark). */
    const scheme = (effective === 'dark' || effective === 'cosmic') ? 'dark' : 'only light';
    const schemeMeta = document.getElementById('metaColorScheme');
    if (schemeMeta) schemeMeta.setAttribute('content', scheme);
    root.style.colorScheme = scheme;
    document.querySelectorAll('.theme-btn').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.themeChoice === theme));
    });
  }

  function setTheme(next) {
    if (!THEME_VALUES.includes(next)) return;
    theme = next;
    saveTheme();
    applyTheme();
  }

  /* v13: 테마 문제 해결 안내 모달 — 열기/닫기.
     닫기는 닫기 버튼·✕ 버튼·바깥(백드롭) 클릭·ESC(<dialog> 기본) 모두 지원한다. */
  function openThemeHelp() {
    const dlg = els.themeHelpDialog;
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  function closeThemeHelp() {
    const dlg = els.themeHelpDialog;
    if (!dlg) return;
    if (typeof dlg.close === 'function') {
      if (dlg.open) dlg.close();
    } else {
      dlg.removeAttribute('open');
    }
  }

  function bindTheme() {
    document.querySelectorAll('.theme-btn').forEach((b) => {
      b.addEventListener('click', () => setTheme(b.dataset.themeChoice));
    });
    if (els.themeHelpBtn) els.themeHelpBtn.addEventListener('click', openThemeHelp);
    if (els.themeHelpClose) els.themeHelpClose.addEventListener('click', closeThemeHelp);
    if (els.themeHelpX) els.themeHelpX.addEventListener('click', closeThemeHelp);
    if (els.themeHelpDialog) {
      // <dialog> 바깥(::backdrop) 클릭 시 이벤트 대상이 dialog 자신이 된다.
      els.themeHelpDialog.addEventListener('click', (e) => {
        if (e.target === els.themeHelpDialog) closeThemeHelp();
      });
      // ESC는 <dialog>가 스스로 닫지만, 구형 브라우저용으로 한 번 더 받아 둔다.
      els.themeHelpDialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeThemeHelp();
      });
    }
    // '시스템' 모드일 때 운영체제 화면 모드가 바뀌면 theme-color 메타도 같이 바꿔 준다.
    try {
      const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
      if (!mq) return;
      const onChange = () => { if (theme === 'system') applyTheme(); };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    } catch (e) { /* 무시 */ }
  }

  // ---------- 소리·진동 피드백 ----------
  function ensureAudio() {
    try {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
      }
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { /* 무시 */ }
  }

  function beep() {
    if (!settings.beep) return;
    try {
      ensureAudio();
      if (!audioCtx) return;
      const t0 = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1850, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.22, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.16);
    } catch (e) { /* 무시 */ }
  }

  function feedbackSuccess() {
    beep();
    try {
      if (typeof navigator.vibrate === 'function') navigator.vibrate(80);
    } catch (e) { /* 무시 */ }
  }

  // ---------- 로또 6/45 QR ----------
  // Celestial Lotto(core.js)의 parseQr와 같은 규칙으로 동행복권 로또 6/45 종이 복권 QR을 푼다.
  // 모양: 주소?v=회차 + (글자 1개 + 번호 12자리) x 게임 수 + 뒤에 붙는 발행 번호
  // 번호를 고르지 않은 칸은 000000000000 으로 들어온다.
  const LOTTO_HOST_RE = /(^|\.)(dhlottery\.co\.kr|645lotto\.net|nlotto\.co\.kr)$/i;
  const LOTTO_LETTERS = 'ABCDEFGHIJ';

  function isLottoGame(nums) {
    return Array.isArray(nums) && nums.length === 6 && new Set(nums).size === 6 &&
      nums.every((n) => Number.isInteger(n) && n >= 1 && n <= 45);
  }

  function parseLottoQr(text) {
    const raw = String(text == null ? '' : text).trim();
    const fail = (code) => ({ ok: false, code, raw });
    // 주소 바로 뒤에는 /, ?, #만 올 수 있다. '진짜주소@가짜주소' 모양을 막는다.
    const m = /^(?:https?:\/\/)?([a-z0-9.-]+)(?::\d{1,5})?(?:[/?#]|$)/i.exec(raw);
    const host = m ? m[1].toLowerCase() : '';
    if (!LOTTO_HOST_RE.test(host)) return fail('not-lottery');
    const v = /^[^?#\s]*\?(?:[^#\s]*&)?v=([^&#\s]+)/i.exec(raw); // # 뒤에 있는 것은 주소의 값이 아니다
    if (!v) return fail('other-lottery');
    const body = /^(\d{1,5})((?:[a-z]\d{12})+)(\d*)$/i.exec(v[1]);
    if (!body) return fail('other-lottery');
    const draw = parseInt(body[1], 10);
    if (draw < 1) return fail('other-lottery');
    const games = [];
    let unreadable = 0;
    for (const part of body[2].match(/[a-z]\d{12}/gi)) {
      const digits = part.slice(1);
      if (/^0+$/.test(digits)) continue;
      const nums = digits.match(/\d{2}/g).map(Number);
      if (isLottoGame(nums)) games.push({ nums: nums.slice().sort((x, y) => x - y), t: part[0].toLowerCase() });
      else unreadable++;
    }
    if (!games.length) return fail('no-games');
    return { ok: true, draw, games, unreadable, serial: body[3] || '', raw };
  }

  function lottoBallBand(n) {
    return n <= 10 ? 1 : n <= 20 ? 2 : n <= 30 ? 3 : n <= 40 ? 4 : 5;
  }

  // 로또 용지 모양: 상단 '1256회 · 5게임'(게임 수 굵게), 아래 A~E 행에 2자리 고정폭 번호 공 6개
  function buildLottoTicket(lotto, compact) {
    const el = document.createElement('div');
    el.className = compact ? 'lotto-ticket compact' : 'lotto-ticket';
    el.setAttribute('role', 'group');
    const games = lotto.games;
    const rowsLabel = games.map((g, i) => `${LOTTO_LETTERS[i] || i + 1} ${g.nums.map(pad2).join(' ')}`).join(', ');
    el.setAttribute('aria-label', `로또 ${lotto.draw}회 ${games.length}게임: ${rowsLabel}`);

    const head = document.createElement('div');
    head.className = 'lotto-head';
    const drawEl = document.createElement('span');
    drawEl.className = 'lotto-draw';
    drawEl.textContent = `${lotto.draw}회`;
    const sep = document.createElement('span');
    sep.className = 'lotto-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';
    const countEl = document.createElement('span');
    countEl.className = 'lotto-count';
    const countB = document.createElement('b');
    countB.textContent = `${games.length}게임`;
    countEl.appendChild(countB);
    head.appendChild(drawEl);
    head.appendChild(sep);
    head.appendChild(countEl);
    el.appendChild(head);

    const rows = document.createElement('div');
    rows.className = 'lotto-rows';
    games.forEach((g, i) => {
      const row = document.createElement('div');
      row.className = 'lotto-row';
      const letter = document.createElement('span');
      letter.className = 'lotto-letter';
      letter.textContent = LOTTO_LETTERS[i] || String(i + 1);
      const balls = document.createElement('span');
      balls.className = 'lotto-balls';
      for (const n of g.nums) {
        const ball = document.createElement('span');
        ball.className = `ball b${lottoBallBand(n)}`;
        ball.textContent = pad2(n);
        balls.appendChild(ball);
      }
      row.appendChild(letter);
      row.appendChild(balls);
      rows.appendChild(row);
    });
    el.appendChild(rows);
    return el;
  }

  // ---------- 결과 표시 ----------
  function renderResultLotto(lotto) {
    if (!els.resultLotto) return;
    els.resultLotto.textContent = '';
    if (!lotto) {
      els.resultLotto.hidden = true;
      if (els.resultRawText) els.resultRawText.textContent = '';
      if (els.btnToggleRaw) {
        els.btnToggleRaw.hidden = true;
        els.btnToggleRaw.textContent = '원문 보기';
        els.btnToggleRaw.setAttribute('aria-expanded', 'false');
      }
      if (els.resultRaw) els.resultRaw.hidden = true;
      return;
    }
    els.resultLotto.appendChild(buildLottoTicket(lotto, false));
    els.resultLotto.hidden = false;
    if (els.resultRawText) els.resultRawText.textContent = lotto.raw;
    if (els.btnToggleRaw) {
      els.btnToggleRaw.hidden = false;
      els.btnToggleRaw.textContent = resultRawOpen ? '원문 숨기기' : '원문 보기';
      els.btnToggleRaw.setAttribute('aria-expanded', String(resultRawOpen));
    }
    if (els.resultRaw) els.resultRaw.hidden = !resultRawOpen;
  }

  function renderResult() {
    if (!lastResult) {
      els.resultCode.textContent = '—';
      els.resultCode.hidden = false;
      renderResultLotto(null);
      els.resultFormat.textContent = '형식';
      els.resultTime.textContent = '';
      els.btnCopy.disabled = true;
      if (els.btnReturn) els.btnReturn.disabled = true;
      setResultThumb(null);
      els.btnSavePhoto.disabled = true;
      return;
    }
    // 로또 6/45 QR은 원문 URL 대신 용지 모양 번호를 보여 주고, 원문은 '원문 보기' 버튼으로만 펼친다.
    // 복사·공유에는 기존과 같이 lastResult.code(원문 QR URL)를 그대로 쓴다.
    const lotto = parseLottoQr(lastResult.code);
    const isLotto = !!lotto.ok;
    renderResultLotto(isLotto ? lotto : null);
    if (isLotto) {
      els.resultCode.textContent = '';
      els.resultCode.hidden = true;
    } else {
      els.resultCode.textContent = lastResult.code;
      els.resultCode.hidden = false;
    }
    els.resultFormat.textContent = isLotto ? '로또 6/45' : formatLabel(lastResult.format);
    els.resultTime.textContent = fmtDateTime(lastResult.ts);
    els.btnCopy.disabled = false;
    if (els.btnReturn) els.btnReturn.disabled = false;
    setResultThumb(lastCapture ? lastCapture.url : null);
    els.btnSavePhoto.disabled = !lastCapture;
  }

  function setResultThumb(url) {
    if (!els.resultThumb) return;
    if (url) {
      if (els.resultThumb.getAttribute('src') !== url) els.resultThumb.src = url;
      els.resultThumb.hidden = false;
    } else {
      els.resultThumb.hidden = true;
      els.resultThumb.removeAttribute('src');
    }
  }

  // ---------- 인식 순간 이미지 캡처 ----------
  // 메모리에 마지막 1장만 보관하며 localStorage·서버로 저장/전송하지 않는다.
  const CAPTURE_MAX_WIDTH = 1280;
  const CAPTURE_QUALITY = 0.85;

  function clearCapture() {
    if (lastCapture && lastCapture.url && lastCapture.url.indexOf('blob:') === 0) {
      try { URL.revokeObjectURL(lastCapture.url); } catch (e) { /* 무시 */ }
    }
    lastCapture = null;
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl || '').split(',');
    if (parts.length < 2) return null;
    const m = /data:([^;]+)/.exec(parts[0]);
    const mime = m ? m[1] : 'image/jpeg';
    const bin = atob(parts[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function makeCaptureCanvas(src) {
    const { w: sw, h: sh } = srcSize(src);
    if (!sw || !sh) return null;
    const scale = Math.min(1, CAPTURE_MAX_WIDTH / sw);
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    try {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(src, 0, 0, w, h);
    } catch (e) {
      return null;
    }
    return c;
  }

  function canvasToJpegBlob(canvas) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (b) => {
        if (settled) return;
        settled = true;
        resolve(b || null);
      };
      try {
        if (typeof canvas.toBlob === 'function') {
          canvas.toBlob((b) => finish(b), 'image/jpeg', CAPTURE_QUALITY);
          setTimeout(() => finish(null), 4000);
          return;
        }
      } catch (e) { /* 아래 DataURL 폴백 */ }
      try {
        finish(dataUrlToBlob(canvas.toDataURL('image/jpeg', CAPTURE_QUALITY)));
      } catch (e) {
        finish(null);
      }
    });
  }

  // source: { type: 'video' } (현재 카메라 프레임) 또는 { src: ImageBitmap|HTMLImageElement } (원본 사진)
  async function captureResultImage(source, token) {
    let canvas = null;
    try {
      if (source && source.type === 'video') {
        const v = els.video;
        if (v && v.readyState >= 2 && v.videoWidth > 0) canvas = makeCaptureCanvas(v);
      } else if (source && source.src) {
        canvas = makeCaptureCanvas(source.src);
      }
    } catch (e) {
      canvas = null;
    }
    if (!canvas) {
      if (token === captureSeq) renderResult();
      return;
    }
    const blob = await canvasToJpegBlob(canvas);
    try { canvas.width = 0; canvas.height = 0; } catch (e) { /* 무시 */ }
    if (!blob || token !== captureSeq) return; // 그 사이 새 인식 결과가 있으면 버림
    clearCapture();
    lastCapture = { blob, url: URL.createObjectURL(blob), ts: lastResult ? lastResult.ts : Date.now() };
    renderResult();
  }

  function captureFileName(code, ts) {
    const safe = String(code == null ? '' : code)
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60);
    return `barcode-${safe || 'scan'}-${fileStamp(ts)}.jpg`;
  }

  async function saveCapturePhoto() {
    if (!lastCapture || !lastCapture.blob || !lastResult) {
      showToast('저장할 사진이 없습니다');
      return;
    }
    const name = captureFileName(lastResult.code, lastResult.ts);
    const blob = lastCapture.blob;

    // 모바일(터치 기기): Web Share API로 사진 공유/저장 우선
    try {
      let file = null;
      if (typeof File === 'function') file = new File([blob], name, { type: 'image/jpeg' });
      const touchDevice = (navigator.maxTouchPoints || 0) > 0;
      if (file && touchDevice && navigator.share && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        showToast('사진을 저장했습니다');
        return;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return; // 사용자가 공유를 취소함
      /* 공유 실패 시 다운로드로 폴백 */
    }

    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast('사진을 저장했습니다');
    } catch (e) {
      showToast('사진 저장에 실패했습니다');
    }
  }

  function flashResult() {
    els.resultCard.classList.remove('flash');
    // 애니메이션 재시작
    void els.resultCard.offsetWidth;
    els.resultCard.classList.add('flash');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => els.resultCard.classList.remove('flash'), 1000);
  }

  function showResultNote(text) {
    els.resultNote.textContent = text;
    clearTimeout(resultNoteTimer);
    resultNoteTimer = setTimeout(() => { els.resultNote.textContent = ''; }, 2600);
  }

  // ---------- 스캔 즉시 자동 복사 ----------
  async function writeClipboard(text) {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') return false;
    try {
      await navigator.clipboard.writeText(String(text));
      return true;
    } catch (e) {
      return false; // 권한 거부·포커스 없음 등은 조용히 무시
    }
  }

  async function autoCopyToClipboard(code) {
    const ok = await writeClipboard(code);
    if (!ok) return; // 실패 시에는 안내 없이 수동 ‘번호 복사’ 버튼을 사용하게 둔다
    if (!lastResult || lastResult.code !== code) return; // 그 사이 새 결과가 들어왔으면 건너뜀
    showResultNote('클립보드에 자동 복사됨');
    showToast('클립보드에 자동 복사됨');
  }

  // ---------- 복사하고 돌아가기 (?return=pickle://...) ----------
  // ?return= 값이 안전한 pickle:// 주소일 때만 [복사하고 돌아가기] 버튼을 노출한다.
  // 일반 [번호 복사]·[전체 복사] 버튼은 그대로 두어 단독 웹 사용에는 영향이 없다.
  function setupReturnButton() {
    returnHref = null;
    const btn = els.btnReturn;
    const bulk = els.btnReturnBulk;
    let raw = null;
    try {
      raw = new URLSearchParams(window.location.search).get('return');
    } catch (e) {
      raw = null;
    }
    const valid = typeof raw === 'string' && raw.length > 0 && !/[\r\n]/.test(raw) && (() => {
      const m = RETURN_URL_RE.exec(raw);
      return !!m && m[0] === raw;
    })();
    if (!valid) {
      if (btn) btn.hidden = true;
      if (bulk) bulk.hidden = true;
      return;
    }
    returnHref = raw;
    if (btn) {
      btn.hidden = false;
      btn.disabled = !lastResult; // 복사할 결과가 생기면 renderResult()에서 활성화
    }
    updateBulkButtons();
  }

  // 사용자 클릭 제스처 안에서 호출한다:
  // (1) 카메라·스캔 스트림 즉시 정지 → (2) 클립보드 복사 → (3) 복사 성공 시 지연 없이 복귀 주소로 이동
  // → (4) 맨 마지막에 보조로만 창 닫기 시도. 복사에 실패하면 자동 복귀하지 않는다.
  async function copyAndReturn(mode) {
    if (!returnHref || returnBusy) return;
    const bulk = mode === 'bulk';
    const text = bulk ? historyCodesText() : (lastResult ? lastResult.code : '');
    if (!text) {
      showToast(bulk ? '복사할 기록이 없습니다' : '복사할 결과가 없습니다');
      return;
    }
    returnBusy = true;
    const buttons = [els.btnReturn, els.btnReturnBulk].filter(Boolean);
    buttons.forEach((b) => { b.disabled = true; });

    // (1) 클릭 제스처 안에서 카메라·스캔 스트림 즉시 정지
    stopCamera();

    // (2) 클립보드 복사 (Clipboard API 우선, 실패 시 textarea + execCommand 폴백)
    const ok = await writeClipboardRobust(text);

    if (!ok) {
      // 복사 실패: 자동 복귀하지 않고 실패 안내만 남긴다. 기존 복사 버튼은 그대로 사용 가능.
      returnBusy = false;
      buttons.forEach((b) => { b.disabled = false; });
      const failMsg = bulk
        ? '복사하지 못했습니다. ‘전체 복사’를 누른 뒤 다시 시도해 주세요'
        : '복사하지 못했습니다. ‘번호 복사’를 누른 뒤 다시 시도해 주세요';
      setViewportMessage(failMsg, true);
      showToast(failMsg, 3600);
      return;
    }

    // (3) 복사 완료: 화면 안내 문구를 바꾸고 곧바로 복귀 주소로 이동 (setTimeout으로 미루지 않음)
    clearTimeout(resultNoteTimer);
    els.resultNote.textContent = COPY_AND_RETURN_MSG;
    setViewportMessage(COPY_AND_RETURN_MSG, false);
    showToast(COPY_AND_RETURN_MSG, 4000);
    window.location.href = returnHref;

    // (4) 맨 마지막에 보조로만 창 닫기 시도 (실패해도 무시)
    try { window.close(); } catch (e) { /* 무시 */ }

    // 이동이 취소(팝업 닫기 등)됐을 때 다시 누를 수 있게 잠시 뒤 풀어 준다
    setTimeout(() => {
      returnBusy = false;
      buttons.forEach((b) => { b.disabled = false; });
    }, 1500);
  }

  // ---------- 인식 성공 처리 ----------
  function onScanSuccess(code, format, ts, captureSource) {
    lastResult = { code, format, ts };
    resultRawOpen = false; // 새 인식 결과는 항상 원문이 접힌 상태로 표시
    captureSeq++;
    const token = captureSeq;
    clearCapture();
    renderResult();
    addHistoryEntry(code, format, ts);
    feedbackSuccess();
    flashResult();
    showResultNote('기록에 추가됨');
    if (settings.autoCopy) autoCopyToClipboard(code);
    if (captureSource) captureResultImage(captureSource, token);
    if (!settings.continuous && running) {
      stopCamera('인식 완료 — ‘다시 스캔’을 누르면 계속합니다');
      els.btnResume.hidden = false;
    }
  }

  function processFrameResults(results) {
    const now = Date.now();
    if (results && results.length) {
      lastFrameDetectedAt = now;
      for (const r of results) {
        const code = String(r && r.text != null ? r.text : '').trim();
        if (!code) continue;
        if (heldCode === code) continue; // 같은 번호가 화면에 계속 잡혀 있으면 중복 처리하지 않음
        if (lastAccepted.code === code && now - lastAccepted.ts < COOLDOWN_MS) {
          heldCode = code; // 쿨다운 중복 → 조용히 무시하고 화면에 잡힌 상태로 기록
          continue;
        }
        heldCode = code;
        lastAccepted = { code, ts: now };
        onScanSuccess(code, r.format, now, { type: 'video' });
        if (!settings.continuous) break;
      }
    } else if (heldCode && now - lastFrameDetectedAt > EMPTY_FRAME_RESET_MS) {
      heldCode = null; // 화면에서 사라진 뒤 다시 비추면 새로 인식
    }
  }

  // ---------- 기록 관리 ----------
  function addHistoryEntry(code, format, ts) {
    history.unshift({ id: genId(), code, format: format || 'unknown', ts, memo: '' });
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
    renderHistory();
  }

  function updateBulkButtons() {
    const empty = history.length === 0;
    if (els.btnCopyAll) els.btnCopyAll.disabled = empty;
    if (els.btnShareAll) els.btnShareAll.disabled = empty;
    if (els.btnReturnBulk) {
      els.btnReturnBulk.hidden = empty || !returnHref;
      els.btnReturnBulk.disabled = empty;
    }
  }

  function renderHistory() {
    const list = els.historyList;
    list.textContent = '';
    els.historyCount.textContent = String(history.length);
    els.historyEmpty.hidden = history.length > 0;
    updateBulkButtons();

    // 상단 요약: 총 N건 (로또 M장 · K게임)
    let lottoTickets = 0;
    let lottoGames = 0;
    for (const item of history) {
      const lotto = parseLottoQr(item.code);
      if (lotto.ok) {
        lottoTickets++;
        lottoGames += lotto.games.length;
      }
    }
    if (els.historySummary) {
      els.historySummary.textContent = history.length
        ? (lottoTickets
          ? `총 ${history.length}건 (로또 ${lottoTickets}장 · ${lottoGames}게임)`
          : `총 ${history.length}건`)
        : '';
      els.historySummary.hidden = history.length === 0;
    }

    const frag = document.createDocumentFragment();
    for (const item of history) {
      frag.appendChild(buildHistoryItem(item));
    }
    list.appendChild(frag);
  }

  function buildHistoryItem(item) {
    const li = document.createElement('li');
    li.className = 'history-item';
    li.dataset.id = item.id;

    // 로또 6/45 QR이면 원문 URL 대신 로또 용지 모양으로 보여 주고, 원문은 '원문 보기' 버튼으로만 펼친다.
    // 복사·전체 복사·목록 공유·CSV는 기존과 같이 item.code(원문 QR URL)를 그대로 쓴다.
    const lotto = parseLottoQr(item.code);
    const isLotto = !!lotto.ok;

    const top = document.createElement('div');
    top.className = 'hi-top';

    let codeEl;
    if (isLotto) {
      codeEl = buildLottoTicket(lotto, true);
    } else {
      codeEl = document.createElement('div');
      codeEl.className = 'hi-code';
      codeEl.textContent = item.code;
    }

    const tag = document.createElement('span');
    tag.className = 'format-tag';
    tag.textContent = isLotto ? '로또 6/45' : formatLabel(item.format);

    top.appendChild(codeEl);
    top.appendChild(tag);

    const timeEl = document.createElement('div');
    timeEl.className = 'hi-time';
    timeEl.textContent = fmtDateTime(item.ts);

    const memo = document.createElement('input');
    memo.className = 'hi-memo';
    memo.type = 'text';
    memo.maxLength = 200;
    memo.placeholder = '메모 입력 (예: 품목명·수량)';
    memo.value = item.memo || '';
    memo.setAttribute('aria-label', isLotto ? `로또 ${lotto.draw}회 메모` : `${item.code} 메모`);

    const actions = document.createElement('div');
    actions.className = 'hi-actions';

    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'btn tiny';
    btnCopy.textContent = '복사';

    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'btn tiny';
    btnSave.textContent = '메모 저장';

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn tiny danger';
    btnDel.textContent = '삭제';

    actions.appendChild(btnCopy);
    actions.appendChild(btnSave);
    actions.appendChild(btnDel);

    li.appendChild(top);
    li.appendChild(timeEl);

    if (isLotto) {
      const rawId = `raw-${item.id}`;
      const rawBtn = document.createElement('button');
      rawBtn.type = 'button';
      rawBtn.className = 'btn tiny raw-toggle';
      rawBtn.textContent = '원문 보기';
      rawBtn.setAttribute('aria-expanded', 'false');
      rawBtn.setAttribute('aria-controls', rawId);

      const rawBox = document.createElement('div');
      rawBox.className = 'raw-box';
      rawBox.id = rawId;
      rawBox.hidden = true;
      const rawText = document.createElement('div');
      rawText.className = 'raw-text';
      rawText.textContent = item.code;
      rawBox.appendChild(rawText);

      rawBtn.addEventListener('click', () => {
        const open = rawBox.hidden;
        rawBox.hidden = !open;
        rawBtn.textContent = open ? '원문 숨기기' : '원문 보기';
        rawBtn.setAttribute('aria-expanded', String(open));
      });

      li.appendChild(rawBtn);
      li.appendChild(rawBox);
    }

    li.appendChild(memo);
    li.appendChild(actions);

    const findItem = () => history.find((h) => h.id === item.id);

    btnCopy.addEventListener('click', () => copyText(item.code));

    memo.addEventListener('input', () => {
      const it = findItem();
      if (!it) return;
      it.memo = memo.value;
      btnSave.classList.add('dirty');
      clearTimeout(memoPersistTimer);
      memoPersistTimer = setTimeout(() => {
        btnSave.classList.remove('dirty');
      }, 700);
    });

    memo.addEventListener('blur', () => {
      const it = findItem();
      if (!it) return;
      if (it.memo !== memo.value) it.memo = memo.value;
      clearTimeout(memoPersistTimer);
      btnSave.classList.remove('dirty');
    });

    btnSave.addEventListener('click', () => {
      const it = findItem();
      if (!it) return;
      it.memo = memo.value;
      clearTimeout(memoPersistTimer);
      btnSave.classList.remove('dirty');
      showToast('메모를 저장했습니다');
    });

    btnDel.addEventListener('click', () => {
      history = history.filter((h) => h.id !== item.id);
      renderHistory();
      showToast('기록을 삭제했습니다');
    });

    return li;
  }

  function exportCsv() {
    if (!history.length) {
      showToast('내보낼 기록이 없습니다');
      return;
    }
    const csvCell = (v) => {
      const s = String(v == null ? '' : v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['번호', '형식', '인식시각', '메모'];
    const rows = history.map((h) => [
      h.code,
      formatLabel(h.format),
      fmtDateTime(h.ts),
      h.memo || ''
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');

    try {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `barcode-history-${fileStamp(Date.now())}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(`CSV로 내보냈습니다 (${history.length}건)`);
    } catch (e) {
      showToast('CSV 내보내기에 실패했습니다');
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy');
        ta.remove();
        if (!ok) throw new Error('copy failed');
      }
      showToast('번호를 복사했습니다');
    } catch (e) {
      showToast('복사하지 못했습니다. 길게 눌러 직접 복사해 주세요');
    }
  }

  // ---------- 기록 일괄 복사·목록 공유 ----------
  function historyCodesText() {
    return history.map((h) => h.code).join('\n');
  }

  async function writeClipboardRobust(text) {
    if (await writeClipboard(text)) return true;
    // Clipboard API가 막힌 환경(권한 거부·비보안 컨텍스트 등)은 textarea + execCommand로 폴백
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '0';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  async function copyAllHistory() {
    if (!history.length) {
      showToast('복사할 기록이 없습니다');
      return;
    }
    const text = historyCodesText();
    const ok = await writeClipboardRobust(text);
    if (!ok) {
      showToast('복사하지 못했습니다. 항목별 복사 버튼을 이용해 주세요');
      return;
    }
    showToast(`${history.length}개 항목을 복사했습니다`);
  }

  async function shareAllHistory() {
    if (!history.length) {
      showToast('공유할 기록이 없습니다');
      return;
    }
    const text = historyCodesText();
    if (typeof navigator.share !== 'function') {
      // Web Share API 미지원 환경: 전체 복사로 자동 폴백
      await copyAllHistory();
      return;
    }
    try {
      await navigator.share({ title: '스캔 목록', text });
      showToast('목록을 공유했습니다');
    } catch (e) {
      if (e && e.name === 'AbortError') return; // 사용자가 공유를 취소함
      // 공유 호출이 실패하면 전체 복사로 폴백
      await copyAllHistory();
    }
  }

  // ---------- 인식 엔진 ----------
  function updateEngineBadge() {
    const b = els.engineBadge;
    b.classList.remove('warn');
    if (engineMode === 'native') {
      b.textContent = '내장 스캐너';
      b.title = 'Chrome 내장 BarcodeDetector 사용 중';
    } else if (engineMode === 'zxing') {
      b.textContent = 'ZXing 엔진';
      b.title = '저장소에 포함된 ZXing 엔진 사용 중';
    } else {
      b.textContent = '엔진 없음';
      b.classList.add('warn');
      b.title = '인식 엔진을 불러오지 못했습니다';
    }
  }

  async function initEngine() {
    // 1) Chrome 내장 BarcodeDetector
    if (typeof window.BarcodeDetector === 'function' && typeof BarcodeDetector.getSupportedFormats === 'function') {
      try {
        const supported = await BarcodeDetector.getSupportedFormats();
        const formats = WANTED_NATIVE_FORMATS.filter((f) => supported.includes(f));
        if (formats.length >= 4) {
          nativeDetector = new BarcodeDetector({ formats });
          engineMode = 'native';
        }
      } catch (e) {
        nativeDetector = null;
      }
    }

    // 2) ZXing 폴백 (저장소에 포함된 단일 번들, 오프라인 동작)
    if (!nativeDetector && window.ZXing && typeof ZXing.MultiFormatReader === 'function') {
      try {
        const BF = ZXing.BarcodeFormat;
        const DT = ZXing.DecodeHintType;
        zxHints = new Map();
        zxHints.set(DT.TRY_HARDER, true);
        zxHints.set(DT.CHARACTER_SET, 'UTF-8');
        zxHints.set(DT.POSSIBLE_FORMATS, [
          BF.QR_CODE, BF.DATA_MATRIX, BF.AZTEC, BF.PDF_417,
          BF.CODE_39, BF.CODE_93, BF.CODE_128, BF.ITF,
          BF.EAN_13, BF.EAN_8, BF.UPC_A, BF.UPC_E, BF.CODABAR
        ]);
        zxReader = new ZXing.MultiFormatReader();
        zxReader.setHints(zxHints);
        engineMode = 'zxing';
      } catch (e) {
        zxReader = null;
        engineMode = 'none';
      }
    }

    updateEngineBadge();
  }

  // ---------- 카메라 ----------
  function setViewportMessage(text, isError) {
    els.viewportMsgText.textContent = text;
    els.viewport.classList.toggle('error', !!isError);
  }

  function describeCameraError(err) {
    const name = (err && err.name) || '';
    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
      case 'SecurityError':
        return "카메라 권한이 거부되었습니다. 주소창 설정(안드로이드 크롬 자물쇠 / 아이폰 사파리 '가A' 또는 설정 → Safari → 카메라)에서 허용한 뒤 다시 시도해 주세요.";
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return '이 기기에서 사용할 수 있는 카메라를 찾지 못했습니다.';
      case 'NotReadableError':
      case 'TrackStartError':
        return '카메라를 열 수 없습니다. 다른 앱이 카메라를 쓰고 있다면 닫고 다시 시도해 주세요.';
      case 'OverconstrainedError':
        return '카메라 설정을 맞출 수 없습니다. 다시 시도해 주세요.';
      case 'AbortError':
        return '카메라 시작이 중단되었습니다. 다시 시도해 주세요.';
      default:
        return '카메라를 시작하지 못했습니다' + (err && err.message ? ` (${err.message})` : '');
    }
  }

  async function requestCameraStream() {
    const md = navigator.mediaDevices;
    try {
      return await md.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      });
    } catch (err) {
      const name = err && err.name;
      if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError' || name === 'TypeError') {
        return await md.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
      }
      throw err;
    }
  }

  async function startCamera() {
    if (running) return;
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setViewportMessage('이 브라우저에서는 카메라를 열 수 없습니다. HTTPS 주소에서 크롬이나 사파리로 열어 주세요.', true);
      showToast('카메라를 사용할 수 없습니다');
      return;
    }

    ensureAudio();
    els.btnStart.disabled = true;
    setViewportMessage('카메라를 여는 중…', false);

    try {
      const s = await requestCameraStream();
      const tracks = s.getVideoTracks();
      if (!tracks.length) {
        s.getTracks().forEach((t) => t.stop());
        throw new Error('no video track');
      }
      stream = s;
      videoTrack = tracks[0];
      els.video.setAttribute('playsinline', '');
      els.video.setAttribute('webkit-playsinline', '');
      els.video.muted = true;
      els.video.srcObject = s;
      try { await els.video.play(); } catch (e) { /* autoplay muted: 보통 즉시 재생 */ }

      if (engineMode === 'none') await initEngine();

      running = true;
      frameBusy = false;
      heldCode = null;
      lastFrameDetectedAt = 0;
      torchOn = false;
      els.viewport.classList.add('scanning');
      els.viewport.classList.remove('error');
      els.btnStart.hidden = true;
      els.btnStop.hidden = false;
      els.btnResume.hidden = true;

      // 손전등 지원 여부 확인
      try {
        const caps = typeof videoTrack.getCapabilities === 'function' ? videoTrack.getCapabilities() : null;
        if (caps && caps.torch) {
          els.btnTorch.hidden = false;
          els.btnTorch.classList.remove('on');
          els.btnTorch.setAttribute('aria-pressed', 'false');
          els.btnTorch.textContent = '🔦 손전등';
        } else {
          els.btnTorch.hidden = true;
        }
      } catch (e) {
        els.btnTorch.hidden = true;
      }

      if (engineMode === 'none') showToast('인식 엔진을 불러오지 못했습니다. 페이지를 새로고침해 주세요', 3200);
      startLoop();
    } catch (err) {
      running = false;
      if (stream) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
        stream = null;
      }
      videoTrack = null;
      els.video.srcObject = null;
      els.viewport.classList.remove('scanning');
      els.btnStart.hidden = false;
      els.btnStop.hidden = true;
      els.btnTorch.hidden = true;
      const msg = describeCameraError(err);
      setViewportMessage(msg, true);
      showToast(msg, 3200);
    } finally {
      els.btnStart.disabled = false;
    }
  }

  function stopCamera(message) {
    running = false;
    loopGen++;
    if (loopTimer) {
      clearTimeout(loopTimer);
      loopTimer = null;
    }
    frameBusy = false;
    heldCode = null;
    if (stream) {
      try { stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
      stream = null;
    }
    videoTrack = null;
    torchOn = false;
    try { els.video.srcObject = null; } catch (e) { /* 무시 */ }
    els.viewport.classList.remove('scanning');
    els.btnStart.hidden = false;
    els.btnStop.hidden = true;
    els.btnTorch.hidden = true;
    els.btnTorch.classList.remove('on');
    els.btnTorch.setAttribute('aria-pressed', 'false');
    els.btnTorch.textContent = '🔦 손전등';
    setViewportMessage(typeof message === 'string' ? message : DEFAULT_IDLE_MSG, false);
  }

  async function toggleTorch() {
    if (!videoTrack) return;
    const next = !torchOn;
    try {
      await videoTrack.applyConstraints({ advanced: [{ torch: next }] });
      torchOn = next;
      els.btnTorch.classList.toggle('on', torchOn);
      els.btnTorch.setAttribute('aria-pressed', String(torchOn));
      els.btnTorch.textContent = torchOn ? '🔦 손전등 켬' : '🔦 손전등';
    } catch (e) {
      els.btnTorch.hidden = true;
      showToast('이 기기에서는 손전등을 켤 수 없습니다');
    }
  }

  // ---------- 스캔 루프 ----------
  function scheduleLoop(fn, delay) {
    const gen = loopGen;
    loopTimer = setTimeout(() => {
      if (running && gen === loopGen) fn();
    }, delay);
  }

  function startLoop() {
    loopGen++;
    if (engineMode === 'native') runNativeLoop();
    else if (engineMode === 'zxing') runZxingLoop();
  }

  async function runNativeLoop() {
    if (!running) return;
    const gen = loopGen;
    const v = els.video;
    if (!frameBusy && v.readyState >= 2 && v.videoWidth > 0) {
      frameBusy = true;
      try {
        const results = await nativeDetector.detect(v);
        if (running && gen === loopGen) {
          const mapped = (results || []).map((r) => ({
            text: String(r.rawValue == null ? '' : r.rawValue),
            format: normFmt(r.format)
          }));
          processFrameResults(mapped);
        }
      } catch (e) { /* 프레임 단위 오류는 무시하고 계속 */ }
      frameBusy = false;
    }
    if (running && gen === loopGen) scheduleLoop(runNativeLoop, 120);
  }

  function runZxingLoop() {
    if (!running) return;
    const gen = loopGen;
    const v = els.video;
    if (v.readyState >= 2 && v.videoWidth > 0) {
      const vw = v.videoWidth;
      const vh = v.videoHeight;
      const maxSide = 960;
      const scale = Math.min(1, maxSide / Math.max(vw, vh));
      const w = Math.max(1, Math.round(vw * scale));
      const h = Math.max(1, Math.round(vh * scale));
      if (zxCanvas.width !== w) zxCanvas.width = w;
      if (zxCanvas.height !== h) zxCanvas.height = h;
      try {
        zxCtx.drawImage(v, 0, 0, w, h);
      } catch (e) { /* 프레임 그리기 실패는 무시 */ }

      let out = null;
      let results = [];
      try {
        const source = new ZXing.HTMLCanvasElementLuminanceSource(zxCanvas);
        const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(source));
        out = zxReader.decodeWithState(bitmap);
      } catch (e) {
        out = null; // NotFoundException 등 = 이번 프레임에서 못 찾음
      }
      if (out) {
        const mapped = normalizeZxResult(out.getText(), zxFormatName(out.getBarcodeFormat()));
        if (mapped.text) results = [mapped];
      }
      if (running && gen === loopGen) processFrameResults(results);
    }
    if (running && gen === loopGen) scheduleLoop(runZxingLoop, 140);
  }

  // ---------- 사진/갤러리 이미지 인식 ----------
  function loadBitmap(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file).catch(() => loadImageElement(file));
    }
    return loadImageElement(file);
  }

  function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('image load failed'));
      };
      img.src = url;
    });
  }

  function srcSize(src) {
    return {
      w: src.naturalWidth || src.videoWidth || src.width || 0,
      h: src.naturalHeight || src.videoHeight || src.height || 0
    };
  }

  function drawRotated(src, maxSide, rot) {
    const { w: sw, h: sh } = srcSize(src);
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const swap = rot === 90 || rot === 270;
    const c = document.createElement('canvas');
    c.width = swap ? h : w;
    c.height = swap ? w : h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    if (rot === 0) {
      ctx.drawImage(src, 0, 0, w, h);
    } else if (rot === 90) {
      ctx.translate(c.width, 0);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(src, 0, 0, w, h);
    } else if (rot === 270) {
      ctx.translate(0, c.height);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(src, 0, 0, w, h);
    } else {
      ctx.translate(c.width, c.height);
      ctx.rotate(Math.PI);
      ctx.drawImage(src, 0, 0, w, h);
    }
    return c;
  }

  function decodeCanvasZx(canvas) {
    try {
      const source = new ZXing.HTMLCanvasElementLuminanceSource(canvas);
      const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(source));
      return zxReader.decode(bitmap, zxHints);
    } catch (e) {
      return null;
    }
  }

  async function decodeImageFile(file) {
    const found = [];

    // 1) 내장 BarcodeDetector (가능한 경우)
    if (nativeDetector) {
      let bmp = null;
      try {
        bmp = await loadBitmap(file);
        const res = await nativeDetector.detect(bmp);
        if (res && res.length) {
          for (const r of res) {
            const text = String(r.rawValue == null ? '' : r.rawValue).trim();
            if (text) found.push({ text, format: normFmt(r.format) });
          }
        }
      } catch (e) { /* ZXing으로 폴백 */ }
      if (bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch (e) { /* 무시 */ }
      }
      if (found.length) return found;
    }

    // 2) ZXing (저장소 내 포함 번들)
    if (zxReader) {
      let bmp = null;
      try {
        bmp = await loadBitmap(file);
        // 해상도·회전을 바꿔가며 시도 (사진 회전·원거리 촬영 대응)
        const attempts = [
          [1600, 0],
          [1000, 0],
          [1600, 90],
          [1600, 270],
          [2400, 0]
        ];
        for (const [maxSide, rot] of attempts) {
          const canvas = drawRotated(bmp, maxSide, rot);
          const out = decodeCanvasZx(canvas);
          if (out) {
            const mapped = normalizeZxResult(out.getText(), zxFormatName(out.getBarcodeFormat()));
            if (mapped.text) {
              found.push(mapped);
              break;
            }
          }
          await new Promise((r) => setTimeout(r, 0));
        }
      } catch (e) { /* 무시 */ }
      if (bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch (e) { /* 무시 */ }
      }
    }

    return found;
  }

  async function handleFileInput(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try { input.value = ''; } catch (e) { /* 무시 */ }

    ensureAudio();
    showToast('이미지에서 바코드를 찾는 중…', 15000);
    await new Promise((r) => setTimeout(r, 40));

    let results = [];
    try {
      results = await decodeImageFile(file);
    } catch (e) {
      results = [];
    }

    if (results.length) {
      const now = Date.now();
      // 원본 사진을 인식 순간 이미지로 캡처(메모리만 사용, 실패해도 인식 결과는 유지)
      let bmp = null;
      try { bmp = await loadBitmap(file); } catch (e) { bmp = null; }
      results.forEach((r, idx) => {
        lastAccepted = { code: r.text, ts: now };
        const isLast = idx === results.length - 1;
        onScanSuccess(r.text, r.format, now, isLast && bmp ? { src: bmp } : null);
      });
      if (bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch (e) { /* 무시 */ }
      }
      heldCode = null;
      showToast('이미지에서 바코드를 인식했습니다');
    } else {
      showToast('이미지에서 바코드를 찾지 못했습니다', 2800);
    }
  }

  // ---------- 설치(PWA) ----------
  function bindInstall() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      els.btnInstall.hidden = false;
    });
    els.btnInstall.addEventListener('click', async () => {
      if (!deferredInstallPrompt) {
        els.btnInstall.hidden = true;
        return;
      }
      try {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
      } catch (e) { /* 무시 */ }
      deferredInstallPrompt = null;
      els.btnInstall.hidden = true;
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      els.btnInstall.hidden = true;
      showToast('홈 화면에 추가했습니다');
    });
  }

  // ---------- 이벤트 연결 ----------
  function bindEvents() {
    els.btnStart.addEventListener('click', () => {
      ensureAudio();
      startCamera();
    });
    els.btnResume.addEventListener('click', () => {
      els.btnResume.hidden = true;
      startCamera();
    });
    els.btnStop.addEventListener('click', () => {
      els.btnResume.hidden = true;
      stopCamera();
    });
    els.btnTorch.addEventListener('click', toggleTorch);

    els.fileCamera.addEventListener('change', () => handleFileInput(els.fileCamera));
    els.fileGallery.addEventListener('change', () => handleFileInput(els.fileGallery));

    els.chkContinuous.checked = settings.continuous;
    els.chkBeep.checked = settings.beep;
    els.chkAutoCopy.checked = settings.autoCopy;
    els.chkAutoCopy.addEventListener('change', () => {
      settings.autoCopy = !!els.chkAutoCopy.checked;
      saveSettings();
    });
    els.chkContinuous.addEventListener('change', () => {
      settings.continuous = !!els.chkContinuous.checked;
      saveSettings();
      if (settings.continuous) els.btnResume.hidden = true;
    });
    els.chkBeep.addEventListener('change', () => {
      settings.beep = !!els.chkBeep.checked;
      saveSettings();
      if (settings.beep) {
        ensureAudio();
        beep();
      }
    });

    els.btnCopy.addEventListener('click', () => {
      if (lastResult) copyText(lastResult.code);
    });
    if (els.btnReturn) els.btnReturn.addEventListener('click', () => copyAndReturn('result'));
    if (els.btnReturnBulk) els.btnReturnBulk.addEventListener('click', () => copyAndReturn('bulk'));
    if (els.btnToggleRaw) els.btnToggleRaw.addEventListener('click', () => {
      if (!lastResult) return;
      const lotto = parseLottoQr(lastResult.code);
      if (!lotto.ok) return;
      resultRawOpen = !resultRawOpen;
      renderResultLotto(lotto);
    });
    els.btnSavePhoto.addEventListener('click', saveCapturePhoto);

    if (els.btnCopyAll) els.btnCopyAll.addEventListener('click', copyAllHistory);
    if (els.btnShareAll) els.btnShareAll.addEventListener('click', shareAllHistory);

    els.btnExport.addEventListener('click', exportCsv);

    els.btnClear.addEventListener('click', () => {
      if (!history.length) {
        showToast('삭제할 기록이 없습니다');
        return;
      }
      els.clearConfirm.hidden = false;
      els.btnClearYes.focus();
    });
    els.btnClearNo.addEventListener('click', () => {
      els.clearConfirm.hidden = true;
    });
    els.btnClearYes.addEventListener('click', () => {
      history = [];
      renderHistory();
      els.clearConfirm.hidden = true;
      showToast('기록을 모두 삭제했습니다');
    });

    // 첫 터치에서 오디오 컨텍스트 잠금 해제 (모바일 크롬 비프음 대비)
    document.addEventListener('pointerdown', ensureAudio, { once: true, passive: true });

    // 탭을 닫거나 백그라운드로 갈 때 카메라 해제
    window.addEventListener('pagehide', () => {
      if (running) stopCamera();
    });
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        /* 오프라인 캐시는 없어도 앱은 동작 */
      });
    });
  }

  // ---------- 새 버전 자동 반영 (v12) ----------
  // 앱을 다시 열었을 때(백그라운드 → 포그라운드) 서비스 워커에 새 버전이 있는지 확인한다.
  // 새 서비스 워커가 제어권을 가져가면(controllerchange) 새로고침을 \"딱 한 번만\" 해서
  // 열어 둔 화면에도 새 테마·CSS를 바로 적용한다. (무한 새로고침은 sessionStorage 가드로 막는다)
  const UPDATE_RELOAD_FLAG = 'barcodeScanner.reloadedForUpdate';
  const UPDATE_CHECK_GAP_MS = 60000;   // 업데이트 확인은 1분에 한 번만

  function setupAutoUpdate() {
    if (!('serviceWorker' in navigator)) return;
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    let alreadyReloaded = false;
    try { alreadyReloaded = sessionStorage.getItem(UPDATE_RELOAD_FLAG) === '1'; } catch (e) { /* 무시 */ }
    if (alreadyReloaded) {
      // 이 새로고침은 업데이트 반영으로 이미 한 번 일어난 것 — 표시를 지워 다음 업데이트 때 다시 반영되게 한다.
      try { sessionStorage.removeItem(UPDATE_RELOAD_FLAG); } catch (e) { /* 무시 */ }
    }

    const reloadOnce = () => {
      if (!hadController || reloading || alreadyReloaded) return;
      reloading = true;
      try { sessionStorage.setItem(UPDATE_RELOAD_FLAG, '1'); } catch (e) { /* 무시 */ }
      location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'sw-activated') reloadOnce();
    });

    let lastCheck = 0;
    const checkForUpdate = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastCheck < UPDATE_CHECK_GAP_MS) return;
      lastCheck = now;
      navigator.serviceWorker.getRegistration().then((reg) => {
        if (reg) return reg.update();
      }).catch(() => { /* 오프라인이면 다음에 다시 확인 */ });
    };
    document.addEventListener('visibilitychange', checkForUpdate);
    window.addEventListener('pageshow', checkForUpdate);
  }

  async function init() {
    bindEvents();
    bindTheme();
    applyTheme();
    setupReturnButton();
    setupAutoUpdate();
    renderResult();
    renderHistory();
    bindInstall();
    registerServiceWorker();
    await initEngine();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
