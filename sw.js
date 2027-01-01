/* 바코드 스캐너 PWA — 서비스 워커 (앱 셸 오프라인 캐시)
 * HTML·JS·CSS는 항상 네트워크 우선(최신 파일을 받아 HTML/JS 버전 엇박자 방지),
 * 네트워크가 없을 때만 캐시로 폴백한다. 아이콘·매니페스트 등 나머지 자산은 캐시 우선.
 * v12: 새 버전이 활성화되면 열려 있던(백그라운드에 있던) 페이지도 새 버전으로 다시 불러오게 한다.
 * v13: 테마 문제 해결 안내 모달 추가 — 캐시 이름·버전 쿼리를 v13으로 올린다.
 * v14: 전체 복사 고정 바·결과 카드 전체 복사 버튼·미인식 카드·카메라 힌트 추가 — 캐시 이름·버전 쿼리를 v14로 올린다.
 */
const CACHE_NAME = 'barcode-scanner-v14';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './styles.css?v=14',
  './app.js',
  './app.js?v=14',
  './zxing.min.js',
  './manifest.json',
  './img/soseum-maker-logo.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

// 이 범위의 HTML·JS·CSS(버전 쿼리 ?v=14 포함)는 네트워크 우선
const NETWORK_FIRST_RE = /\.(?:html|js|css)$/i;
const ROOT_PATH = new URL('./', self.location.href).pathname;

// 설치 시점에 이전 캐시가 있었다면 = 이미 쓰던 사용자의 버전 업그레이드
let isUpgrade = false;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      isUpgrade = keys.some((k) => k !== CACHE_NAME);
    } catch (e) { /* 무시 */ }
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
    );
    await self.clients.claim();
    // 열려 있던(백그라운드에 있던) 페이지도 새 버전으로 바로 다시 불러온다.
    // 구버전 화면이 그대로 남아 새 테마 색이 안 보이는 일을 막는다. 첫 설치 때는 건드리지 않는다.
    // ※ navigate() 결과를 기다리면 활성화가 끝나기 전에 내비게이션이 막혀 멈출 수 있으므로 기다리지 않는다.
    if (!isUpgrade) return;
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      try { client.postMessage({ type: 'sw-activated', version: CACHE_NAME }); } catch (e) { /* 무시 */ }
      try { Promise.resolve(client.navigate(client.url)).catch(() => {}); } catch (e) { /* 무시 */ }
    }
  })());
});

function isNetworkFirst(req, url) {
  if (req.mode === 'navigate') return true;
  if (url.pathname === ROOT_PATH || url.pathname === ROOT_PATH + 'index.html') return true;
  return NETWORK_FIRST_RE.test(url.pathname);
}

// 네트워크 우선: 성공 응답은 캐시에 갱신 저장, 실패(오프라인·서버 오류) 시에만 캐시 폴백
async function networkFirst(req, isNavigation) {
  const cache = await caches.open(CACHE_NAME);
  const fromCache = async () => {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    return isNavigation ? cache.match('./index.html') : undefined;
  };
  try {
    // 브라우저 HTTP 캐시에 기대지 않고 매번 서버에 재검증(조건부 요청)한다
    const res = await fetch(req, { cache: 'no-cache' });
    if (res && res.ok) {
      const copy = res.clone();
      const key = isNavigation ? './index.html' : req;
      cache.put(key, copy).catch(() => {});
      return res;
    }
    return (await fromCache()) || res;
  } catch (err) {
    const cached = await fromCache();
    if (cached) return cached;
    return new Response('오프라인 상태이며 캐시된 파일이 없습니다.', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

// 캐시 우선 + 백그라운드 갱신 (아이콘·매니페스트·엔진 번들 등)
function cacheFirst(req) {
  return caches.match(req, { ignoreSearch: true }).then((cached) => {
    const networkFetch = fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => cached || Response.error());
    return cached || networkFetch;
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isNavigation = req.mode === 'navigate';
  if (isNetworkFirst(req, url)) {
    event.respondWith(networkFirst(req, isNavigation));
    return;
  }

  event.respondWith(cacheFirst(req));
});
