# SafeOn JSON-LD 백엔드

현재 입력은 프로젝트 `data/`의 대피소·병원·재난문자 JSON-LD 3개입니다. 실행 방법은 프로젝트 루트의 `README.md`를 참고하세요. `backend/requirements-jsonld-lock.txt`에는 이번 검증 환경의 정확한 패키지 버전을 기록했습니다.

## 로딩과 필드 매핑

- `config.py`: `data/`의 현재 JSON-LD 파일을 선택합니다. 사본이 없으면 프로젝트 상위 폴더의 같은 파일명을 찾습니다. `SAFEON_SHELTER_JSONLD`, `SAFEON_HOSPITAL_JSONLD`, `SAFEON_ALERT_JSONLD` 환경변수로 경로를 지정할 수 있습니다.
- `jsonld_sources.py`: RDFLib의 JSON-LD 파서로 `@context`, 자료형, 목록 및 이름 있는 `@graph`를 읽고 기존 API 모델에 필요한 트리플을 추가합니다. 원본 파일·리소스 ID·원본 트리플은 유지합니다. 파일별 그래프는 분리합니다.
- `rdf_store.py`: 시작 시 한 번 로딩하고 모든 라우터가 공유합니다. 현재 XML 입력은 받지 않습니다.
- `facilities.py`: 평면 좌표·주소·연락처·법정동코드와 대피소 상태·수용인원·위치·지정일을 API에 매핑합니다.
- `alerts.py`, `alert_statistics.py`: 제공된 법정동코드를 기준으로 문자 조회 및 고유 ID 통계를 만듭니다. 원본 수신지역 이름·ID 목록도 보존합니다.

대피소는 `http://schema.org/`, 병원과 문자는 `https://schema.org/`를 사용하므로 두 네임스페이스를 처리합니다. 대피소 원본 리소스 ID가 `http://127.0.0.1:3333/...`인 경우에도 그대로 보존하며 해당 주소에 접속하지 않습니다. 법정동코드는 `https://example.org/safeon/area/{10자리 코드}`로 공통 연결합니다.

새 시설 파일에는 지번주소·시설/기관 분류·병원 두 번째 전화번호·실제 정보 갱신시각이 없습니다. 없는 값은 `null`이며, 지정일을 갱신시각으로 사용하지 않습니다. 대피소 상세 화면에서는 시설 구분과 시설 정보 갱신 항목을 표시하지 않습니다.

대피소 수용 인원은 화면에 `최대 수용 인원`으로 표시합니다. 병원 상세는 연락처와 진료 여부 문의 안내를 표시하며, 데이터가 없는 기관 유형과 운영 상태 행은 표시하지 않습니다. 좌표가 있는 시설에는 카카오맵 목적지 길찾기 링크를 제공합니다. 링크에는 해당 시설의 이름·좌표만 넣으며 사용자의 위치를 자동으로 넣지 않습니다. URL 규칙: https://apis.map.kakao.com/web/guide/#routeurl

## API

기본 주소: http://127.0.0.1:8001

| 경로 | 용도 |
|---|---|
| `/api/health` | 로딩 상태, 실제 입력 파일, 객체·결측 건수 |
| `/api/validation` | 좌표·식별자·지역 연결 검증 |
| `/api/facilities` | 병원·대피소 통합 목록 |
| `/api/facilities/map` | 지도 영역 안의 모든 일치 시설 좌표·이름·주소 |
| `/api/shelters`, `/api/shelters/{id}` | 대피소 목록·상세 |
| `/api/hospitals`, `/api/hospitals/{id}` | 병원 목록·상세 |
| `/api/alerts`, `/api/alerts/{id}` | 문자 목록·상세 |
| `/api/alerts/metadata` | 자료 기간, 유형·긴급등급·지역 선택값 |
| `/api/statistics/alerts` | 고유 문자 수, 월·유형·지역별 통계 |

시설 목록: `q`, `region_code`, `include_children`, `category_code`, `category`, `status`, `lat`, `lon`, `radius_m`, `sort`, `limit`, `offset`. 현재 JSON-LD에는 분류가 없어 분류 조건은 일치하는 값이 없습니다. `status`는 대피소에만 적용합니다. 거리순 또는 반경 검색에는 위도·경도가 필요하며 거리는 WGS84 직선거리입니다.

지도 API는 필수 경계값 `west`, `south`, `east`, `north`와 `q`, `kind`, `region_code`, `include_children`, `status`, `lat`, `lon`, `radius_m`을 받습니다. 반환 `total`은 현재 지도 영역의 시설 수이며 `items`는 그 영역의 모든 일치 좌표입니다. 목록 페이지의 36개·200개 제한과 분리돼 있습니다. 통합 지도에서는 `status`를 대피소에만 적용해 병원을 제외하지 않습니다. `west > east`인 경계는 날짜변경선을 가로지르는 범위로 처리합니다.

화면은 좌표를 격자로 묶되 시설을 생략하지 않습니다. 숫자 묶음을 누르면 전체 구성 시설 목록과 확대 버튼을 표시합니다. 지도 이동·확대 시 영역을 다시 조회하며 이전 요청을 취소합니다. 초기 목록에 없는 지도 시설도 상세를 열 수 있습니다. 반경 선택은 직선거리 1·3·5·10·30km이며, 내 위치가 없을 때는 시연 위치로도 사용할 수 있습니다.

문자 목록·통계: `q`, `region_code`, `include_children`, `start_date`, `end_date`, `disaster_type`, `emergency_level`, `view=all|map`. 목록에만 `sort=created_desc|created_asc`, `limit`, `offset`을 적용합니다. 한 페이지 최대 200건입니다. 날짜는 한국 시간 기준, 시작일·종료일을 포함합니다. 시간대 없는 원본을 한국 시간으로 해석하는 프로젝트 정책이며 제공기관의 공식 시간대 확인과는 구분합니다.

사용 예:

```http
GET /api/shelters?region_code=4311000000&status=사용중&limit=36
GET /api/alerts?region_code=4311000000&view=map&limit=36
GET /api/statistics/alerts?region_code=4311000000&view=map
```

현재 JSON-LD 검증: 대피소 18,814개, 병원 529개, 문자 60,081건. 청주시 전체 문자 374건, 지도 활용 가능 문자 202건. 관측 기간 2023-09-01 ~ 2026-10-31. 관측 범위가 수집의 완전성이나 실시간 운영상태를 보증하지는 않습니다.
