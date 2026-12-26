# 바코드 스캐너 (PWA)

안드로이드 크롬에서 카메라로 바코드·QR 코드를 바로 스캔하고, 기록·메모·CSV 내보내기를 할 수 있는 설치형 웹앱(PWA)입니다.

- 배포 주소: <https://meobius72.github.io/barcode-scanner/>
- 서버 없음: 모든 처리는 브라우저(기기) 안에서 이루어지며, 카메라 영상은 어디로도 전송되지 않습니다. 스캔 기록은 브라우저 `localStorage`에만 저장됩니다.

## 기능

- **실시간 카메라 자동 스캔** — 후면 카메라(`facingMode: environment`)를 켜고 가이드 상자에 바코드가 들어오면 자동 인식. 시작/정지, 지원 기기에서는 손전등(torch) 토글.
- **사진 찍기 / 갤러리 선택** — `capture="environment"` 카메라 촬영, 갤러리 이미지 파일에서도 인식.
- **지원 형식** — EAN-13, EAN-8, UPC-A, UPC-E, Code 128, Code 39, Code 93, ITF, QR Code, DataMatrix, PDF417, Aztec, Codabar.
- **인식 엔진** — Android Chrome 내장 `BarcodeDetector` 우선 사용, 미지원 환경에서는 저장소에 포함된 ZXing(`zxing.min.js`, 오프라인 동작)으로 자동 폴백.
- **피드백** — 큰 번호 표시, 형식 태그, 번호 복사, 비프음(Web Audio, 켜기/끄기), 진동(`navigator.vibrate(80)`).
- **자동 복사** — 스캔 성공 시 `navigator.clipboard.writeText`로 번호를 자동 복사하고 결과 카드에 `클립보드에 자동 복사됨`을 표시. 브라우저가 복사를 막으면 조용히 무시하고 `번호 복사` 버튼으로 수동 복사. `자동 복사` 토글로 끌 수 있음(기본 켜짐, `localStorage` 저장).
- **호출한 앱으로 돌아가기** — 주소에 `?return=pickle://...`(안전한 `pickle://` 스킴만 허용)이 있으면 결과 카드에 `앱으로 돌아가기` 링크를 표시. 그 외 값이나 파라미터가 없으면 숨김.
- **중복 방지** — 같은 번호는 화면에 계속 잡혀 있으면 한 번만 기록, 사라졌다 다시 비춰도 2초 쿨다운. `연속 스캔` 끄면 한 번 인식 후 멈춤.
- **기록 관리** — `localStorage` 저장, 항목별 메모, 개별 삭제, 전체 삭제(인라인 2단계 확인), CSV 내보내기(UTF-8 BOM, 엑셀 한글 호환).
- **PWA** — `manifest.json`, 서비스 워커(`sw.js`) 앱 셸 오프라인 캐시, 192/512 아이콘. HTTPS(GitHub Pages)에서 홈 화면에 추가 가능.
- **화면** — 모바일 세로 화면 우선, 라이트/다크 모드(`prefers-color-scheme`) 자동, 모든 터치 컨트롤 최소 44px.

## 파일

| 파일 | 설명 |
|---|---|
| `index.html` | 앱 화면 |
| `styles.css` | 스타일(라이트/다크) |
| `app.js` | 카메라·스캔·기록 로직 |
| `zxing.min.js` | ZXing 폴백 엔진 — `@zxing/library` 0.21.3 UMD 빌드 (Apache-2.0, unpkg에서 받은 단일 번들) |
| `manifest.json` | PWA 매니페스트 |
| `sw.js` | 서비스 워커 |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | 앱 아이콘 |

## 사용법 (안드로이드 크롬)

1. <https://meobius72.github.io/barcode-scanner/> 접속 → 크롬 메뉴의 **홈 화면에 추가**(또는 주소창의 설치 안내)로 앱처럼 설치.
2. **카메라 시작** → 카메라 권한 허용 → 바코드를 가이드 상자에 맞추면 자동 인식.
3. 사진에 찍힌 바코드는 **사진 찍기** 또는 **갤러리 선택**으로 인식.
