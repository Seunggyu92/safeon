# SafeOn · 재난안전 지도

현재 데이터 입력은 JSON-LD 3개입니다. 기존 XML 데이터나 정적 시설·재난문자 목록을 API 결과로 사용하지 않습니다.

## sangwon-v2 내려받기

```powershell
git clone --branch sangwon-v2 --single-branch https://github.com/Seunggyu92/safeon.git
cd safeon
```

이 브랜치에는 실행에 필요한 프론트엔드·백엔드·경계 자료·JSON-LD 원본 3개가 모두 들어 있습니다. JSON-LD는 Git에 실제 파일로 포함하므로 Git LFS나 다른 폴더의 데이터가 필요하지 않습니다. 가상환경은 아래 명령으로 설치합니다. GitHub 웹에서 압축 파일을 내려받을 때는 먼저 `sangwon-v2` 브랜치를 선택하세요.

## 현재 입력 파일

`data/`에는 제공받은 다음 파일의 원본과 동일한 사본이 있습니다.

- `civil_defense_shelter_csv.jsonld`: 대피시설 18,814개 (사용중 17,229개, 사용중지 1,585개)
- `hospital_flat.jsonld`: 병원 529개
- `긴급재난문자_정제완료.jsonld`: 문자 60,081건 (지도 활용 가능 42,716건)

파일을 교체한 뒤 API를 재시작하면 반영됩니다. JSON-LD의 법정동코드를 그대로 사용합니다.

## 실행 (프로젝트 루트, PowerShell)

Python 3.12 이상을 사용합니다. 가상환경이 없다면 최초 한 번 설치합니다.

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

첫 번째 창에서 API를 시작합니다. JSON-LD 그래프를 읽는 동안 기다렸다가 `Application startup complete` 이후 사용합니다.

```powershell
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8001
```

두 번째 창에서 화면 서버를 시작합니다.

```powershell
.\.venv\Scripts\python.exe -m http.server 8000 --bind 127.0.0.1
```

화면: http://127.0.0.1:8000 · API 문서: http://127.0.0.1:8001/docs

## 검증

시설 지도는 목록 페이지와 별도로 현재 지도 영역의 모든 시설을 조회하고, 가까운 시설은 숫자로 묶어 표시합니다. 묶음을 누르면 개별 시설을 선택하거나 지도를 확대할 수 있습니다. 시설 상세에는 카카오맵 길찾기가 있으며, 내 위치 또는 시연 위치를 기준으로 1·3·5·10·30km 반경 검색을 할 수 있습니다. 필터 초기화는 현재 탭의 검색 조건과 지역을 전국 기본값으로 되돌립니다.

```powershell
.\.venv\Scripts\python.exe -m backend.test_jsonld
.\.venv\Scripts\python.exe -m backend.test_facility_map
node --test tests/alert-map.test.cjs tests/facilities.test.cjs tests/location.test.cjs
.\.venv\Scripts\python.exe -m backend.validate
# API 실행 상태에서 현재 JSON-LD 원본과 HTTP 응답을 비교
.\.venv\Scripts\python.exe -m backend.verify_jsonld
```

현재 JSON-LD 검증 결과는 `reports/jsonld/verification.json`, 화면 확인 기록은 `reports/jsonld/verification.md`에 있습니다. 이전 XML 입력·백업은 이 브랜치의 실행 파일에서 제외했습니다.

시설·문자 API와 필드 매핑은 `backend/README.md`, 지도 집계는 `backend/ALERTS.md`를 참고하세요.

## 데이터 연결

상단 **데이터 연결**에서 전체 재난문자의 수신지역과 안전시설 관계를 탐색합니다. 기존 흰색·초록색 디자인을 사용하고 시설 찾기·재난문자 이력과 연결됩니다.

- K1: 법정동코드의 시·도 / 상위 시·군 / 시·군·구 / 읍·면·동 / 리 포함 관계. 여러 수신지역은 합집합으로 처리하며 시설 종류+ID로 중복을 제거합니다.
- K2: 병원→대피시설과 대피시설→병원 양방향 반경 검색. 10·20·30km를 선택하면 지도에 반경 원·전체 시설 마커·직선 연결선을 표시합니다. 기존 GeographicLib의 WGS84 측지선 거리를 사용하며 행정구역으로 제한하지 않습니다.
- 지역·본문·기간·재난유형·전체/지도 활용 대상·개별 문자 ID 필터, 사용중 대피시설 필터를 제공합니다.
- **재난유형 선택 → 개별 재난문자 선택 → 원본 수신 법정동코드 각각 → 해당 범위의 병원·대피시설**로 탐색합니다. 데이터에 있는 35개 유형을 모두 선택할 수 있습니다. 전체 집계도 제공하며 이 수치는 실제 로딩 결과입니다.
- 같은 모델을 노드 그래프와 박스 연결도로 표현합니다. 코드들을 하나의 코드 노드로 합치지 않으며, 코드별 집계에서 개별 시설을 펼칠 수 있습니다. **기록 더 펼치기**와 **법정동코드 더 보기**에 고정 표시 상한은 없습니다.
- 노드·연결선에서 실제 기록과 코드 근거를 확인하고 기존 지도·상세로 이동합니다. SVG는 현재 펼친 연결도, CSV는 필터의 전체 관계를 저장합니다.

추가 DB·라이브러리는 필요하지 않습니다. 실행 명령은 위와 같습니다. 상세 API·집계 의미·제한은 `backend/CONNECTIONS.md`를 참고하세요.

```powershell
.\.venv\Scripts\python.exe -W ignore::DeprecationWarning -m unittest backend.test_jsonld backend.test_facility_map backend.test_alerts backend.test_connections
node --test tests/alert-map.test.cjs tests/facilities.test.cjs tests/location.test.cjs tests/connections.test.cjs
# API 실행 상태. 제공받은 시제품 core.js와 전체 데이터·CSV를 독립 비교합니다.
node tests/verify-connections.cjs
# 독립 검증용 원본 core.js도 tests/reference/safeon-core.js에 포함되어 있습니다.
```

실제 데이터 검증 결과는 `reports/connections/verification.json`, 브라우저 확인 기록은 `reports/connections/verification.md`에 있습니다.
