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
  // v14: 미인식(사진에서 바코드를 읽지 못한 건) — 메모리에만 잠시 두는 임시 항목
  const MAX_UNRECOGNIZED = 8;
  const CAM_HINT_DELAY_MS = 3800;    // 카메라를 켜고 이만큼 지나도 하나도 못 읽으면 힌트를 띄운다
  const DEFAULT_IDLE_MSG = '‘카메라 시작’을 누르면 바코드를 자동으로 인식합니다';
  // 호출한 앱으로 돌아가는 링크(?return=)는 pickle:// 스킴만 허용한다(오픈 리다이렉트·XSS 차단)
  const RETURN_URL_RE = /^pickle:\/\/[a-zA-Z0-9._~:\/?#\[\]@!$&'()*+,;=-]+$/;
  // [복사하고 돌아가기] 안내 문구
  const COPY_AND_RETURN_MSG = '복사 완료 · 피클 앱으로 이동 중 (이 창은 닫으셔도 됩니다)';

  const FORMAT_LABELS = {
    ean_13: 'EAN-13', ean_8: 'EAN-8', upc_a: 'UPC-A', upc_e: 'UPC-E',
    code_128: 'Code 128', code_39: 'Code 39', code_93: 'Code 93', itf: 'ITF',
    qr_code: 'QR Code', data_matrix: 'DataMatrix', pdf417: 'PDF417', aztec: 'Aztec', codabar: 'Codabar',
    manual: '직접 입력',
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
    camHint: $('camHint'),
    btnCamHintPhoto: $('btnCamHintPhoto'),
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
    btnCopyAllResult: $('btnCopyAllResult'),
    // v14: 미인식 카드·배지와 하단 고정 바
    unrecognizedCard: $('unrecognizedCard'),
    unrecognizedList: $('unrecognizedList'),
    unrecCount: $('unrecCount'),
    btnUnrecCloseAll: $('btnUnrecCloseAll'),
    unrecognizedBadge: $('unrecognizedBadge'),
    stickyBulkBar: $('stickyBulkBar'),
    stickyCount: $('stickyCount'),
    stickyCopyAll: $('stickyCopyAll'),
    stickyShareAll: $('stickyShareAll'),
    stickyReturnBulk: $('stickyReturnBulk'),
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
  // v14: 사진에서 바코드를 읽지 못한 건. 스캔 기록(history)과 분리해 전체 복사·목록 공유·CSV에 섞이지 않는다.
  let unrecognized = [];
  let replaceTargetId = null;    // '다른 사진'으로 바꿀 미인식 항목 id
  let replaceSeq = 0;
  let camHintTimer = null;       // 카메라 인식 힌트 예약 타이머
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

  function showToast(msg, ms = 2200, kind) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('fail', kind === 'fail');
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

  // v14: 인식 실패는 성공(80ms 한 번)과 다른 짧은 두 번 진동으로 구분한다.
  function feedbackFail() {
    try {
      if (typeof navigator.vibrate === 'function') navigator.vibrate([35, 60, 35]);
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
    const buttons = [els.btnReturn, els.btnReturnBulk, els.stickyReturnBulk].filter(Boolean);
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
    // v14: 인식에 성공하면 카메라 힌트를 숨기고, 이 카메라 세션에서는 다시 띄우지 않는다.
    if (running) {
      clearCamHintTimer();
      hideCamHint();
    }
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
    const count = history.length;
    const empty = count === 0;
    if (els.btnCopyAll) els.btnCopyAll.disabled = empty;
    if (els.btnShareAll) els.btnShareAll.disabled = empty;
    if (els.btnReturnBulk) {
      els.btnReturnBulk.hidden = empty || !returnHref;
      els.btnReturnBulk.disabled = empty;
    }
    // v14: 마지막 인식 결과 카드의 ‘전체 복사 (N)’ — 기록이 있을 때만 보인다.
    if (els.btnCopyAllResult) {
      els.btnCopyAllResult.hidden = empty;
      els.btnCopyAllResult.disabled = empty;
      els.btnCopyAllResult.textContent = `전체 복사 (${count})`;
    }
    updateStickyBulkBar();
  }

  // v14: 2건 이상 기록이 쌓이면 화면 하단에 고정되는 미니 바.
  // 본문이 바에 가리지 않도록 body.has-sticky-bulk + --sticky-bar-h로 아래 여유를 준다.
  function updateStickyBulkBar() {
    const bar = els.stickyBulkBar;
    if (!bar) return;
    const count = history.length;
    const show = count >= 2;
    if (els.stickyCount) els.stickyCount.textContent = `${count}건 인식`;
    if (els.stickyCopyAll) els.stickyCopyAll.disabled = count === 0;
    if (els.stickyShareAll) els.stickyShareAll.disabled = count === 0;
    if (els.stickyReturnBulk) {
      els.stickyReturnBulk.hidden = !returnHref || count === 0;
      els.stickyReturnBulk.disabled = count === 0;
    }
    bar.hidden = !show;
    document.body.classList.toggle('has-sticky-bulk', show);
    if (show) {
      document.documentElement.style.setProperty('--sticky-bar-h', `${bar.offsetHeight || 0}px`);
    } else {
      document.documentElement.style.removeProperty('--sticky-bar-h');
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

  // ---------- v14: 미인식(사진에서 바코드를 읽지 못한 건) ----------
  // 사진으로 스냅했는데 바코드를 못 찾으면 토스트로만 끝내지 않고, 사진 미리보기과
  // ‘직접 입력 · 보정 재시도 · 다른 사진’ 버튼을 가진 항목으로 남긴다.
  // 메모리에만 머물며 저장·전송하지 않고, 스캔 기록(history)과 분리되어 전체 복사·목록 공유·CSV에 섞이지 않는다.
  function revokeUnrecUrl(item) {
    if (item && item.url && item.url.indexOf('blob:') === 0) {
      try { URL.revokeObjectURL(item.url); } catch (e) { /* 무시 */ }
    }
  }

  function removeUnrecognized(id) {
    const idx = unrecognized.findIndex((u) => u.id === id);
    if (idx < 0) return null;
    const item = unrecognized.splice(idx, 1)[0];
    revokeUnrecUrl(item);
    renderUnrecognized();
    return item;
  }

  function clearUnrecognized() {
    unrecognized.forEach(revokeUnrecUrl);
    unrecognized = [];
    renderUnrecognized();
  }

  // 실패한 사진의 미리보기 사본(최대 1280px JPEG)을 만들고 미인식 항목으로 넣는다.
  async function addUnrecognized(file) {
    let previewBlob = null;
    let bmp = null;
    try { bmp = await loadBitmap(file); } catch (e) { bmp = null; }
    if (bmp) {
      const c = makeCaptureCanvas(bmp);
      if (c) {
        previewBlob = await canvasToJpegBlob(c);
        try { c.width = 0; c.height = 0; } catch (e) { /* 무시 */ }
      }
      if (typeof bmp.close === 'function') {
        try { bmp.close(); } catch (e) { /* 무시 */ }
      }
    }
    if (!previewBlob) previewBlob = file;
    let url = null;
    try { url = previewBlob ? URL.createObjectURL(previewBlob) : null; } catch (e) { url = null; }
    const item = {
      id: genId(),
      ts: Date.now(),
      name: file && file.name ? String(file.name).slice(0, 80) : '',
      file: file || null,   // 보정 재시도는 원본 해상도로 한다
      blob: previewBlob,    // 기록으로 넘어갈 때 ‘인식 순간 사진’으로 쓰는 축소본
      url,
      attempts: 0,
      manualOpen: false,
      busy: false
    };
    unrecognized.unshift(item);
    while (unrecognized.length > MAX_UNRECOGNIZED) revokeUnrecUrl(unrecognized.pop());
    return item;
  }

  function renderUnrecognized() {
    const n = unrecognized.length;
    if (els.unrecCount) els.unrecCount.textContent = String(n);
    if (els.unrecognizedCard) els.unrecognizedCard.hidden = n === 0;
    if (els.unrecognizedBadge) {
      els.unrecognizedBadge.hidden = n === 0;
      els.unrecognizedBadge.textContent = `미인식 ${n}건`;
    }
    const list = els.unrecognizedList;
    if (!list) return;
    list.textContent = '';
    const frag = document.createDocumentFragment();
    for (const item of unrecognized) frag.appendChild(buildUnrecognizedItem(item));
    list.appendChild(frag);
  }

  function highlightUnrecognized(id) {
    if (!els.unrecognizedList) return;
    els.unrecognizedList.querySelectorAll('.unrec-item.fail-flash').forEach((el) => el.classList.remove('fail-flash'));
    const li = els.unrecognizedList.querySelector(`.unrec-item[data-id="${id}"]`);
    if (!li) return;
    void li.offsetWidth;
    li.classList.add('fail-flash');
    setTimeout(() => li.classList.remove('fail-flash'), 1000);
  }

  function buildUnrecognizedItem(item) {
    const li = document.createElement('li');
    li.className = 'unrec-item';
    li.dataset.id = item.id;

    if (item.url) {
      const img = document.createElement('img');
      img.className = 'unrec-thumb';
      img.alt = '미인식 사진 미리보기';
      img.decoding = 'async';
      img.src = item.url;
      li.appendChild(img);
    }

    const meta = document.createElement('div');
    meta.className = 'unrec-meta';
    const tag = document.createElement('span');
    tag.className = 'unrec-tag';
    tag.textContent = '미인식';
    const time = document.createElement('span');
    time.className = 'unrec-time';
    time.textContent = fmtDateTime(item.ts);
    meta.appendChild(tag);
    meta.appendChild(time);
    if (item.attempts > 0) {
      const at = document.createElement('span');
      at.className = 'unrec-attempts';
      at.textContent = `보정 ${item.attempts}회 시도`;
      meta.appendChild(at);
    }
    if (item.name) {
      const nm = document.createElement('span');
      nm.className = 'unrec-name';
      nm.textContent = item.name;
      meta.appendChild(nm);
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'unrec-x';
    x.setAttribute('aria-label', '미인식 항목 닫기');
    x.textContent = '✕';
    x.addEventListener('click', () => {
      removeUnrecognized(item.id);
      showToast('미인식 항목을 닫았습니다');
    });
    meta.appendChild(x);

    const actions = document.createElement('div');
    actions.className = 'unrec-actions';

    const btnManual = document.createElement('button');
    btnManual.type = 'button';
    btnManual.className = 'btn tiny primary unrec-manual';
    btnManual.textContent = '직접 입력';

    const btnRetry = document.createElement('button');
    btnRetry.type = 'button';
    btnRetry.className = 'btn tiny unrec-retry';
    btnRetry.textContent = '보정 재시도';

    const btnOther = document.createElement('button');
    btnOther.type = 'button';
    btnOther.className = 'btn tiny unrec-other';
    btnOther.textContent = '다른 사진';

    actions.appendChild(btnManual);
    actions.appendChild(btnRetry);
    actions.appendChild(btnOther);

    // 직접 입력 폼 (기본 숨김)
    const form = document.createElement('form');
    form.className = 'unrec-manual-form';
    form.noValidate = true;
    form.hidden = !item.manualOpen;

    const label = document.createElement('label');
    label.className = 'unrec-manual-label';
    label.textContent = '사진을 보며 번호를 직접 입력하세요';

    const input = document.createElement('input');
    input.className = 'unrec-manual-input';
    input.type = 'text';
    input.autocomplete = 'off';
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('enterkeyhint', 'done');
    input.placeholder = '예: 8801234567890';
    input.setAttribute('aria-label', '미인식 사진의 번호 직접 입력');

    const mbtns = document.createElement('div');
    mbtns.className = 'unrec-manual-btns';
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn tiny primary';
    submit.textContent = '기록에 추가';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn tiny unrec-manual-cancel';
    cancel.textContent = '취소';
    mbtns.appendChild(submit);
    mbtns.appendChild(cancel);
    form.appendChild(label);
    form.appendChild(input);
    form.appendChild(mbtns);

    btnManual.addEventListener('click', () => {
      const open = form.hidden;
      unrecognized.forEach((u) => { u.manualOpen = false; });
      item.manualOpen = open;
      renderUnrecognized();
      if (open) {
        try {
          const live = els.unrecognizedList.querySelector(`.unrec-item[data-id="${item.id}"] .unrec-manual-input`);
          if (live) live.focus();
        } catch (e) { /* 무시 */ }
      }
    });

    cancel.addEventListener('click', () => {
      item.manualOpen = false;
      renderUnrecognized();
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = String(input.value || '').trim();
      if (!code) {
        showToast('번호를 입력해 주세요', 2200, 'fail');
        try { input.focus(); } catch (err) { /* 무시 */ }
        return;
      }
      addManualEntry(item, code);
    });

    btnRetry.addEventListener('click', () => retryEnhanced(item.id));
    btnOther.addEventListener('click', () => pickReplacementPhoto(item.id));

    li.appendChild(meta);
    li.appendChild(actions);
    li.appendChild(form);
    return li;
  }

  // 결과 카드의 ‘인식 순간 사진’을 미인식 항목의 축소본으로 채운다.
  function setCaptureFromBlob(blob, ts) {
    if (!blob) return;
    clearCapture();
    try {
      lastCapture = { blob, url: URL.createObjectURL(blob), ts: ts || Date.now() };
      renderResult();
    } catch (e) { /* 미리보기 실패는 무시 */ }
  }

  function addManualEntry(item, code) {
    const ts = Date.now();
    // 직접 입력: 기록에 추가하고 결과 카드에도 마지막 인식으로 올린다(사진 미리보기 포함).
    onScanSuccess(code, 'manual', ts, null);
    setCaptureFromBlob(item.blob, ts);
    showResultNote('직접 입력으로 기록에 추가됨');
    removeUnrecognized(item.id);
    showToast(`직접 입력으로 기록에 추가했습니다 (${code})`);
  }

  // 보정 재시도: 회전·흑백/대비 강화·중앙 확대 크롭·반전을 바꿔 가며 다시 읽는다.
  const ENHANCE_PLANS = [
    { label: '90° 회전', rot: 90, maxSide: 1600, crop: 1 },
    { label: '270° 회전', rot: 270, maxSide: 1600, crop: 1 },
    { label: '흑백·대비 강화', rot: 0, maxSide: 1600, crop: 1 },
    { label: '90° 회전 + 흑백·대비', rot: 90, maxSide: 1600, crop: 1 },
    { label: '중앙 확대 + 흑백·대비', rot: 0, maxSide: 1800, crop: 0.6 },
    { label: '중앙 더 확대 + 흑백·대비', rot: 0, maxSide: 1800, crop: 0.4 },
    { label: '반전 + 흑백·대비', rot: 0, maxSide: 1600, crop: 1, invert: true },
    { label: '작은 크기 + 흑백·대비', rot: 0, maxSide: 1000, crop: 1 }
  ];

  // 회색조 변환 + 2%~98% 구간 대비 펼침(+ 필요하면 반전)
  function enhanceCanvasPixels(ctx, w, h, invert) {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const n = w * h;
    const lum = new Uint8Array(n);
    const hist = new Uint32Array(256);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const l = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      lum[j] = l;
      hist[l]++;
    }
    let acc = 0;
    let lo = 0;
    const loTarget = n * 0.02;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= loTarget) { lo = v; break; } }
    acc = 0;
    let hi = 255;
    const hiTarget = n * 0.98;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n - hiTarget) { hi = v; break; } }
    if (hi - lo < 24) hi = Math.min(255, lo + 24);
    const span = Math.max(1, hi - lo);
    for (let j = 0; j < n; j++) {
      let v2 = ((lum[j] - lo) * 255) / span;
      v2 = v2 < 0 ? 0 : v2 > 255 ? 255 : v2;
      if (invert) v2 = 255 - v2;
      const i = j * 4;
      d[i] = v2;
      d[i + 1] = v2;
      d[i + 2] = v2;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // 보정 계획 하나를 캠버스로 만든다: 회전 · 중앙 크롭 · (선택) 흑백·대비 강화.
  function buildEnhancedCanvas(src, plan) {
    const { w: sw, h: sh } = srcSize(src);
    if (!sw || !sh) return null;
    const crop = plan.crop && plan.crop < 1 ? Math.max(0.2, plan.crop) : 1;
    const cw = Math.max(1, Math.round(sw * crop));
    const ch = Math.max(1, Math.round(sh * crop));
    const sx = Math.round((sw - cw) / 2);
    const sy = Math.round((sh - ch) / 2);
    const swap = plan.rot === 90 || plan.rot === 270;
    const maxSide = plan.maxSide || 1600;
    // 원본보다 키우지 않되, 중앙 크롭은 최대 3배까지 확대해 작은 바코드도 읽게 한다.
    const scale = Math.min(maxSide / Math.max(cw, ch), crop < 1 ? 3 : 1);
    const dw = Math.max(1, Math.round(cw * scale));
    const dh = Math.max(1, Math.round(ch * scale));
    const c = document.createElement('canvas');
    c.width = swap ? dh : dw;
    c.height = swap ? dw : dh;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    if (plan.rot === 90) { ctx.translate(c.width, 0); ctx.rotate(Math.PI / 2); }
    else if (plan.rot === 270) { ctx.translate(0, c.height); ctx.rotate(-Math.PI / 2); }
    else if (plan.rot === 180) { ctx.translate(c.width, c.height); ctx.rotate(Math.PI); }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, sx, sy, cw, ch, 0, 0, dw, dh);
    try { enhanceCanvasPixels(ctx, c.width, c.height, !!plan.invert); } catch (e) { /* 픽셀 보정 실패 시 원본 그대로 */ }
    return c;
  }

  async function decodeImageEnhanced(source) {
    if (!source) return null;
    let bmp = null;
    try { bmp = await loadBitmap(source); } catch (e) { return null; }
    let found = null;
    try {
      for (const plan of ENHANCE_PLANS) {
        const canvas = buildEnhancedCanvas(bmp, plan);
        if (!canvas) continue;
        const res = await decodeCanvasAny(canvas);
        try { canvas.width = 0; canvas.height = 0; } catch (e) { /* 무시 */ }
        if (res && res.text) {
          found = { text: res.text, format: res.format, plan: plan.label };
          break;
        }
        await new Promise((r) => setTimeout(r, 0)); // 화면이 멈추지 않게 한 프레임 양보
      }
    } finally {
      if (bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch (e) { /* 무시 */ }
      }
    }
    return found;
  }

  async function retryEnhanced(id) {
    const item = unrecognized.find((u) => u.id === id);
    if (!item || item.busy) return;
    item.busy = true;
    const btn = els.unrecognizedList.querySelector(`.unrec-item[data-id="${id}"] .unrec-retry`);
    if (btn) { btn.disabled = true; btn.textContent = '보정 중…'; }

    let found = null;
    try {
      found = await decodeImageEnhanced(item.file || item.blob);
    } catch (e) {
      found = null;
    }
    item.busy = false;

    const live = unrecognized.find((u) => u.id === id);
    if (!live) return; // 그 사이 닫혔거나 다른 처리로 사라졌다

    if (found && found.text) {
      const ts = Date.now();
      onScanSuccess(found.text, found.format, ts, null);
      setCaptureFromBlob(live.blob, ts);
      showResultNote('보정 재시도로 인식됨');
      removeUnrecognized(id);
      showToast(`보정(${found.plan})으로 인식했습니다`);
      return;
    }

    live.attempts = (live.attempts || 0) + 1;
    feedbackFail();
    renderUnrecognized();
    highlightUnrecognized(id);
    showToast('보정해도 읽지 못했어요. 직접 입력해 보세요', 2800, 'fail');
  }

  // ‘다른 사진’: 파일 선택을 다시 열고, 고른 사진으로 이 미인식 항목을 대신한다.
  function pickReplacementPhoto(id) {
    if (!els.fileGallery) return;
    replaceTargetId = id;
    const token = ++replaceSeq;
    try { els.fileGallery.value = ''; } catch (e) { /* 무시 */ }
    try {
      els.fileGallery.click();
    } catch (e) {
      replaceTargetId = null;
      return;
    }
    // 파일 선택을 취소하면 change가 오지 않는다 — 창이 다시 앞으로 오면 잠시 뒤 대상 지정을 푼다.
    window.addEventListener('focus', () => {
      setTimeout(() => {
        if (replaceSeq === token && replaceTargetId === id) replaceTargetId = null;
      }, 1500);
    }, { once: true });
  }

  // ---------- v14: 카메라 인식 힌트 ----------
  function clearCamHintTimer() {
    if (camHintTimer) {
      clearTimeout(camHintTimer);
      camHintTimer = null;
    }
  }

  function hideCamHint() {
    if (els.camHint) els.camHint.hidden = true;
  }

  // 카메라를 켜고 CAM_HINT_DELAY_MS 동안 하나도 못 읽으면 힌트를 띄운다(성공·정지 시 숨김).
  function scheduleCamHint() {
    clearCamHintTimer();
    camHintTimer = setTimeout(() => {
      camHintTimer = null;
      if (running && els.camHint) els.camHint.hidden = false;
    }, CAM_HINT_DELAY_MS);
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

  // ZXing 리더를 준비한다(저장소에 포함된 단일 번들, 오프라인 동작).
  // v14: 내장 BarcodeDetector를 쓰는 기기에서도 사진·보정 재시도가 ZXing으로 한 번 더 시도할 수 있게 분리했다.
  function ensureZxReader() {
    if (zxReader) return true;
    if (!(window.ZXing && typeof ZXing.MultiFormatReader === 'function')) return false;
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
      return true;
    } catch (e) {
      zxReader = null;
      return false;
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
    if (!nativeDetector) {
      engineMode = ensureZxReader() ? 'zxing' : 'none';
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
      // v14: 카메라를 켜자 3.8초 안에 하나도 못 읽으면 힌트 배너를 띄운다(성공·정지 시 숨김).
      hideCamHint();
      scheduleCamHint();
      startLoop();
    } catch (err) {
      running = false;
      clearCamHintTimer();
      hideCamHint();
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
    clearCamHintTimer();
    hideCamHint();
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

  // v14: 캠버스 하나를 내장 BarcodeDetector → ZXing 순서로 읽는다(보정 재시도·보정 크롭 시도 공용).
  async function decodeCanvasAny(canvas) {
    if (nativeDetector) {
      try {
        const res = await nativeDetector.detect(canvas);
        if (res && res.length) {
          for (const r of res) {
            const text = String(r.rawValue == null ? '' : r.rawValue).trim();
            if (text) return { text, format: normFmt(r.format) };
          }
        }
      } catch (e) { /* ZXing으로 폴백 */ }
    }
    ensureZxReader();
    if (zxReader) {
      const out = decodeCanvasZx(canvas);
      if (out) {
        const mapped = normalizeZxResult(out.getText(), zxFormatName(out.getBarcodeFormat()));
        if (mapped.text) return mapped;
      }
    }
    return null;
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
    ensureZxReader();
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

    // v14: ‘다른 사진’으로 고른 사진이면 그 미인식 항목을 새 사진으로 대신한다.
    const replaceId = replaceTargetId;
    replaceTargetId = null;

    ensureAudio();
    showToast('이미지에서 바코드를 찾는 중…', 15000);
    await new Promise((r) => setTimeout(r, 40));

    if (replaceId) {
      // 새 사진으로 대신하므로 이전 미인식 항목은 먼저 닫는다(새 사진도 실패하면 새 항목으로 남는다).
      if (unrecognized.some((u) => u.id === replaceId)) removeUnrecognized(replaceId);
    }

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
      // v14: 토스트만 띄우고 끝내지 않고, 사진을 보며 ‘직접 입력 · 보정 재시도 · 다른 사진’을
      //      할 수 있는 미인식 항목으로 남긴다(메모리 기반, 저장·전송 없음).
      const item = await addUnrecognized(file);
      feedbackFail();
      renderUnrecognized();
      if (item) {
        highlightUnrecognized(item.id);
        try {
          const li = els.unrecognizedList.querySelector(`.unrec-item[data-id="${item.id}"]`);
          if (li && typeof li.scrollIntoView === 'function') li.scrollIntoView({ block: 'nearest' });
        } catch (e) { /* 무시 */ }
      }
      showToast('이미지에서 바코드를 찾지 못했습니다', 2800, 'fail');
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
    // v14: 결과 카드의 ‘전체 복사 (N)’와 하단 고정 바
    if (els.btnCopyAllResult) els.btnCopyAllResult.addEventListener('click', copyAllHistory);
    if (els.stickyCopyAll) els.stickyCopyAll.addEventListener('click', copyAllHistory);
    if (els.stickyShareAll) els.stickyShareAll.addEventListener('click', shareAllHistory);
    if (els.stickyReturnBulk) els.stickyReturnBulk.addEventListener('click', () => copyAndReturn('bulk'));
    if (els.btnCamHintPhoto) els.btnCamHintPhoto.addEventListener('click', () => {
      if (els.fileCamera) els.fileCamera.click();
    });
    if (els.btnUnrecCloseAll) els.btnUnrecCloseAll.addEventListener('click', () => {
      if (!unrecognized.length) return;
      clearUnrecognized();
      showToast('미인식 항목을 모두 닫았습니다');
    });
    window.addEventListener('resize', () => {
      if (els.stickyBulkBar && !els.stickyBulkBar.hidden) updateStickyBulkBar();
    });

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
    renderUnrecognized();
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
