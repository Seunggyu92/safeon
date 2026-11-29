# 재난문자 API 및 통합 안내

이 문서는 재난문자 담당자의 추가 구현입니다. 시설 API·공유 RDF 로더·거리 계산은 기존 코드를 그대로 사용합니다. 공통 서버 진입점 `backend/main.py`에는 시작 시 `AlertIndex(store.graph("alerts"))` 생성과 라우터 두 개 등록만 추가했습니다. 데이터베이스·두 번째 API 서버·별도 RDF 로더는 만들지 않았습니다. 온톨로지 관계도·DTD·XSD도 추가하지 않았습니다.

## Windows 실행

Python 3.12 이상을 사용합니다. 프로젝트 루트에서 PowerShell 창 두 개를 열어 실행합니다.

```powershell
# 첫 번째 창: 최초 한 번 설치
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
# API (시작 시 약 1분간 RDF 로딩, ready 로그 이후 사용)
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8001
```

```powershell
# 두 번째 창: 프론트엔드
.\.venv\Scripts\python.exe -m http.server 8000 --bind 127.0.0.1
```

화면: <http://127.0.0.1:8000>, API 문서: <http://127.0.0.1:8001/docs>, 상태: <http://127.0.0.1:8001/api/health>.

`py`가 없으면 설치한 Python의 `python` 명령 또는 전체 경로로 바꿉니다. 현재 작업 환경에서는 Windows의 `python`이 실행 별칭이어서 Codex의 번들 Python 3.12.14와 별도 작업용 패키지 디렉터리로 실제 실행했습니다. 번들 경로는 다른 PC에서 사용할 필요가 없습니다. `--reload`는 큰 그래프를 반복 로딩하므로 사용하지 않습니다.

프론트의 API 주소는 `assets/config.js`의 `apiBaseUrl`에서 관리합니다. 다른 프론트 포트를 쓰면 공통 서버 CORS 허용 목록도 확인하세요. `file://`로 열지 않습니다. 배경지도는 OpenStreetMap 연결, 시설 마커는 시설 API 연결로 각각 동작합니다. 배경 타일 오류가 나면 기존 행정구역 지도가 표시됩니다. 시설 API 오류는 목록에 별도로 표시됩니다.

## 최종 RDF와 원본

서버가 읽는 최종 파일은 아래입니다. 수신지역 정의와 문자 연결은 별도 파일이 아니라 이 재난문자 RDF 한 파일에 함께 있습니다.

`data/_EA_B8_B4_EA_B8_89_EC_9E_AC_EB_82_9C_EB_AC_B8_EC_9E_90_RDF_XML.xml`

원본 보관: `backups/alert-rdf-originals/`의 같은 이름. SHA-256은 `1abc5aa36a0447af8f9b53db95251a6f5f4c38ca2f3a16f9c64fe2d7360b5210`입니다. 변환 후 해시는 `reports/alerts/uri-normalization.json`에 기록됩니다. 프론트·진입점의 변경 전 파일은 `backups/before-alert-integration/`에 있습니다.

처음 제공된 프로젝트의 RDF 3개는 132~134바이트의 Git LFS 포인터였습니다. 다운로드 폴더에 있던 실제 파일을 각 포인터의 SHA-256·크기와 대조한 뒤 복원했습니다. 시설 RDF의 내용은 복원된 원본과 동일하며 시설 코드도 수정하지 않았습니다. ZIP 산출물에는 실제 RDF가 들어 있습니다. Git 저장소에 반영할 때는 기존 `.gitattributes`의 LFS 설정을 유지하세요.

## URI 변환을 다시 실행하기

```powershell
.\.venv\Scripts\python.exe -m backend.normalize_alert_areas
```

이 명령은 재난문자 파일만 다룹니다. 제공받은 `법정동코드 전체자료.txt`를 CP949에서 UTF-8 TSV로 옮긴 `backend/reference/legal-dong.tsv`를 사용합니다. 폐지 여부를 포함한 전체 자료에서 **전체 지역명이 정확히 같고 법정동코드가 유일한 경우**만 `https://example.org/safeon/area/{10자리 법정동코드}`로 변경합니다. 유효코드만 추려 과거의 다른 코드를 현재 코드로 바꾸지 않습니다. 이름 정규화·개칭 추정·숫자 ID 패딩·목록 순서 대응은 하지 않습니다. 참고 자료의 기준일은 제공되지 않아 `reference_snapshot_date=null`로 명시했습니다.

수정은 확인된 자원의 `rdf:about` 및 `rdf:resource` 속성에만 적용합니다. 원래의 `ea:code`는 원천 수신지역 ID로 그대로 보존합니다. 명칭이 다른 ID 변형 자원도 원래 정의를 기준으로 각각 판정합니다. 시도·시군구·읍면동·리는 서로 다른 코드와 URI를 유지합니다. 같은 이름에 코드가 여러 개 있으면 폐지 여부만으로 선택하지 않고 미확인으로 남깁니다. `전체` 등 법정동 자료와 정확히 일치하지 않는 표기도 임의 변환하지 않습니다.

원본을 기준으로 항상 같은 최종 바이트를 생성합니다. 실행 중 변경된 파일이 원본·정규화 결과와 다르면 덮어쓰지 않고 오류를 냅니다. 적용 전에 완전한 RDF 트리플 집합을 URI 대응표로 변환한 기대 그래프와 비교합니다. 파싱·문자 객체 수·지역 연결·정의 누락·리터럴/분류/날짜 보존이 확인되어야 파일을 교체합니다. 매 요청이나 서버 시작 시 URI를 치환하지 않습니다. `changed_attributes`는 원본 대비 변환량, `this_run_changed_attributes`는 해당 실행에서의 실제 변경량입니다.

대응표: `reports/alerts/uri-crosswalk.csv`, 전체 검증·미확인 사유: `reports/alerts/uri-normalization.json`.

## API

| GET 경로 | 응답 |
|---|---|
| `/api/alerts` | `total`, `limit`, `offset`, `items`, `time_policy` |
| `/api/alerts/{문자ID}` | 목록과 같은 문자 객체 하나. 없으면 404 |
| `/api/alerts/metadata` | 전체/활용 가능 수, 어휘 코드·명칭, 확인된 지역, 관측 시작·종료일 |
| `/api/statistics/alerts` | `total`, `monthly`, `by_region`, `by_disaster_type`, 미연결 규모, 자료 범위 |

목록과 통계에 동일하게 적용되는 매개변수:

| 이름 | 의미 |
|---|---|
| `q` | 본문 검색. NFKC·대소문자·공백 정규화는 비교에만 사용하고 원문은 보존 |
| `region_code` | 10자리 법정동코드. 없으면 미연결 문자를 포함한 전체 |
| `include_children` | 기본 true. 확인된 전체 지역명 계층의 하위 수신지역 포함 |
| `start_date`, `end_date` | `YYYY-MM-DD`, 한국 시간 기준. 종료일 전체 포함 |
| `disaster_type` | 재난유형 코드. 메타데이터에서 제공 |
| `emergency_level` | 긴급등급 코드. 메타데이터에서 제공 |
| `view` | `all` 또는 `map`. map은 `ea:webUsable=true`만 포함 |

목록 전용: `sort=created_desc`(기본) / `created_asc`, `limit=1..200`(기본 36), `offset>=0`.
잘못된 날짜·지역 코드 형식·보기·정렬·페이지 값, 시작일>종료일은 422입니다. 형식이 유효하지만 알려지지 않은 지역은 0건을 반환합니다. 원본 값이 없으면 null 또는 빈 수신지역 목록입니다. 중복 문자 ID나 scalar 충돌은 시작 단계에서 실패시켜 조용히 덮어쓰지 않습니다.

문자 응답은 `id`, `rdf_uri`, `body`, `created_at`, `source_created_at`, `disaster_type`, `emergency_level`, `map_usable`, `source_recipient_names`, `source_recipient_ids`, `recipient_regions`입니다. 유형·등급 객체는 `code/name/rdf_uri`, 수신지역 객체는 `rdf_uri/legal_code/source_ids/names/connection_status`를 가집니다. `linked`, `unverified`, `undeclared` 상태를 구분합니다. 원본 수신지역 문자열과 RDF의 다중 지역 연결을 함께 보존하며 원천 ID와 이름을 순서로 결합하지 않습니다.

```http
GET /api/alerts?region_code=4311000000&view=map&start_date=2024-07-01&end_date=2024-07-31&disaster_type=3&emergency_level=4372&limit=36
GET /api/statistics/alerts?region_code=4311000000&view=map&start_date=2024-07-01&end_date=2024-07-31&disaster_type=3&emergency_level=4372
GET /api/alerts/242364
```

첫 두 요청은 실제 파일에서 13건입니다. 정확한 실제 응답 예시는 `reports/alerts/api-examples.json`에 있습니다.

## 시간과 자료 범위

실제 RDF `ea:createdAt`은 시간대 없는 `xsd:dateTime`이며 원본 설명에도 시간대를 추가하지 않았다고 기록되어 있습니다. 제공기관의 [행정안전부 긴급재난문자 안내](https://www.safetydata.go.kr/disaster-data/view?dataSn=228)를 확인했지만 공개 설명에서 원본 시간대의 명시적 보증은 확인하지 못했습니다. 따라서 UTC로 해석하지 않습니다. 프로젝트 요구에 따라 날짜 조회·월 집계에서는 원본 벽시계를 한국 시간으로 취급하며, `time_policy.source_timezone_confirmed=false`로 응답·화면에 그 한계를 밝힙니다. 원본 시각 문자열에 근거 없는 오프셋을 추가하지 않습니다. 명시적인 오프셋이 있는 입력은 KST로 변환한 뒤 비교합니다. 제공기관의 시간대 확인은 후속 과제입니다.

자료 관측 범위는 실제 파일의 최소·최대 시각에서 계산합니다(현재 2023-09-01~2026-10-31). 연속 수집·월 전체의 완전성을 보증하는 메타데이터는 없습니다. 원본 전체에 레코드가 있는 월에서 현재 필터의 문자가 없으면 0건, 원본 자체에 레코드가 없는 월은 null(`자료 없음`)입니다. 관측 범위 밖을 0건으로 채우지 않습니다. `coverage_complete=false`, `complete_calendar_month=false`는 이 한계를 명시합니다.

## 고유 문자 집계와 지역 계층

각 버킷은 고유 문자 ID 집합으로 계산합니다. 같은 문자의 B·C 수신지역이 A 아래 있으면 A 집합에는 그 ID가 한 번만 들어갑니다. 월별·유형별도 같은 기준입니다. 지역 합계는 전체 고유 문자 수와 같다고 가정하지 않습니다.

하위 조회는 URI 문자열 동일 여부나 숫자 접두사만으로 구현하지 않았습니다. 법정동 참고 자료의 전체 지역명에 존재하고 코드가 유일한 조상 관계를 구축합니다. 같은 코드에 여러 시점의 이름이 있으면 공통으로 확인되는 조상만 사용합니다. 기존 경계·카탈로그의 신구 지역을 임의로 합치지 않습니다. 상위 지역에 보낸 문자를 하위 지역으로 추정 배분하지 않으므로, 지역 필터는 그 지역과 확인된 하위 지역에 명시적으로 연결된 문자만 찾습니다.

`unlinked_message_count`는 미연결 수신지역이 하나 이상 있거나 수신지역이 없는 고유 문자 수입니다. 일부 지역이 연결되어도 미확인 항목이 남으면 포함됩니다. `unlinked_recipient_entry_count`는 선택된 문자들의 미연결 수신지역 항목 수입니다. 전국·시도 `전체`와 같이 의미를 읽을 수 있어도 법정동코드가 확인되지 않은 항목은 여기에 남깁니다. 지역 미연결 문자는 전국 전체 조회에서 삭제하지 않습니다.

## 프론트와 다른 담당자 코드의 연결

`assets/api-integration.js`가 API 요청·화면용 필드 매핑·목록/통계·상세를 담당하고 `app.js`의 기존 Leaflet·화면 구성을 재사용합니다. 정적 `assets/messages.js`와 카탈로그의 시설 배열을 결과 데이터로 사용하지 않습니다. 지역명·경계 카탈로그만 지도 표시용으로 유지합니다. 시설 ID는 화면에서 `kind:id`로 구분해 충돌을 막습니다.

시설 화면은 기존 `/api/hospitals`, `/api/shelters` 목록·상세를 사용합니다. 공통 시설 API는 status를 모든 행에 적용하므로, 병원까지 `사용중` 조건으로 제외하지 않도록 병원/대피소를 각각 요청하고 목록을 합칩니다. 시설 API 코드는 수정하지 않았습니다. 정렬·거리·지역·유형·검색은 시설 API에 전달하며, 두 종류 목록의 상위 N개를 가져와 병합한 상위 N개를 표시합니다. 더 보기 요청은 API 한도 200개를 넘지 않도록 분할합니다. 마커는 현재 불러온 페이지의 시설을 표시합니다.

문자 목록·통계·지도는 같은 조건 객체로 요청합니다. 필터 변경 시 첫 36건부터 다시 표시하고, AbortController와 요청 버전으로 오래된 목록·통계·상세 응답을 차단합니다. 로딩·빈 결과·API 오류·상세 오류를 구분합니다. 오류에서 정적 데이터로 대체하지 않습니다. API를 재시작한 뒤 다시 불러오기를 누르면 재요청합니다. 데이터 파일을 교체한 서버에 이미 열린 화면은 새로고침하면 메타데이터도 다시 읽습니다.

## 검증 실행

```powershell
.\.venv\Scripts\python.exe -m backend.test_alerts
.\.venv\Scripts\python.exe -m backend.verify_alerts
# 실제 API 프로세스를 종료하고 위 uvicorn 명령으로 다시 시작한 뒤
.\.venv\Scripts\python.exe -m backend.verify_alerts --after-restart
```

`test_alerts`는 합성 RDF로 한국 날짜 경계, 오프셋 변환, 형제 지역 중복 제거, 다중 수신지역, 미연결 유지, boolean 의미, 빈 월/자료 없는 월, 누락 값, 입력 오류·정렬·페이지·상세를 검사합니다. `verify_alerts`는 보관된 **원본 XML을 독립적으로 스트리밍 분석**해 실행 중인 서버와 비교합니다. RDF를 요청마다 다시 로드하지 않습니다. 보고서는 `reports/alerts/live-before-restart.json`, `live-after-restart.json`입니다. 브라우저 확인 기록 및 12개 요구사항의 결과는 `reports/alerts/verification.md`를 참고하세요.

## 병합 대상과 남은 문제

신규: `backend/alerts.py`, `alert_statistics.py`, `api/alerts.py`, `api/statistics.py`, `normalize_alert_areas.py`, `reference/legal-dong.tsv`, `test_alerts.py`, `verify_alerts.py`, 이 문서, `assets/config.js`, `assets/api-integration.js`, `reports/alerts/`.

최소 공통 변경: `backend/main.py`의 import·시작 인덱스·라우터 등록. 화면 변경: `app.js`, `index.html`, `styles.css`. 데이터 변경: 재난문자 RDF 한 파일. 원본 보관은 `backups/`입니다. 시설 RDF는 LFS 실체 복원 외 변경하지 않았고, 시설 API·로더·시설 URI 정규화 모듈에는 변경이 없습니다. 팀원의 진행 중인 작업에 통째로 덮어쓰지 말고 이 목록과 백업을 기준으로 diff를 병합하세요.

남은 문제: 131개 수신지역 자원의 확정 법정동 매핑, 법정동 참고 자료의 정확한 기준일·유효기간, 제공기관 원본 시간대의 공식 확인, 과거 문자와 현재 시설·지도 경계의 시점 차이입니다. 과거 문자의 수신 범위나 당시 시설 운영상태를 현재 경계·시설 정보로 단정하지 않습니다. 외부 배경 타일은 네트워크 상태에 따라 달라질 수 있습니다.
