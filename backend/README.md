# SafeOn 백엔드

> 아래는 시설 담당자의 기존 명세입니다. 추가된 재난문자 API·통계·프론트 연결과 현재 Windows 실행법은 [ALERTS.md](ALERTS.md)를 참고하세요. 현재 프론트는 실제 API를 사용하며 재난문자 지역 URI 정규화도 추가되었습니다.

## 실행 (Windows PowerShell)

프로젝트 폴더(`safeon-main/safeon-main`)에서 실행합니다. Python 3.13 이상을 권장합니다.

```powershell
python -m pip install -r backend\requirements.txt
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8001
```

API 문서: `http://127.0.0.1:8001/docs`

상태 확인: `http://127.0.0.1:8001/api/health`

기본 RDF 경로는 저장소의 `data/`에 있는 제공 파일 3개입니다. `data/`가 없는 기존 압축본에서는 프로젝트의 한 단계 상위 폴더를 사용합니다. Git LFS 파일을 받은 뒤 실행하세요(`git lfs pull`). 다른 경로를 쓰려면 서버 실행 전에 `SAFEON_SHELTER_RDF`, `SAFEON_HOSPITAL_RDF`, `SAFEON_ALERT_RDF` 환경변수를 설정합니다. RDF/XML은 시작할 때 한 번씩 RDFLib 메모리 그래프에 파싱합니다. 파일 교체 후에는 서버를 재시작합니다. `--reload`는 개발 편의용이지만 대용량 그래프를 다시 읽으므로 권장하지 않습니다. 데이터베이스는 사용하지 않습니다.

기존 프론트엔드는 `index.html` + 순수 JavaScript + Leaflet이며, `assets/catalog.js`와 `assets/messages.js`를 읽습니다. 현재 프론트에는 API 호출 코드가 없습니다. 프론트 전체 API 연결은 팀원 담당이므로 이 작업에서 건드리지 않았습니다. 정적 페이지를 `python -m http.server 8000`으로 열면 API의 CORS 허용 주소에 `localhost/127.0.0.1:8000`이 포함되어 있습니다. Vite `5173`, Live Server `5500`도 허용합니다.

## 시설 API

기본 주소: `http://127.0.0.1:8001`

| 경로 | 용도 |
|---|---|
| `GET /api/facilities` | 병원과 대피소 통합 목록. `kind=hospital` 또는 `kind=shelter` 가능 |
| `GET /api/hospitals` | 병원 목록 |
| `GET /api/hospitals/{id}` | 병원 상세 |
| `GET /api/shelters` | 대피소 목록 |
| `GET /api/shelters/{id}` | 대피소 상세 |
| `GET /api/health` | 로딩 완료 여부와 객체·좌표 결측 건수 |
| `GET /api/validation` | RDF 검증 결과, 파일·대상 예시 |

목록 매개변수:

| 이름 | 의미 |
|---|---|
| `q` | 원본명, 정규화명, 도로명주소, 지번주소의 공백 무시 검색 |
| `region_code` | 10자리 법정동코드 |
| `include_children` | `true` 기본값. 시·도나 시·군·구의 하위 지역 포함 |
| `category_code` | 병원 분류코드(예: `G009`) |
| `category` | 병원 분류명 또는 대피소 유형의 정확한 문자열 |
| `status` | 대피소 원본 운영상태의 정확한 문자열 |
| `lat`, `lon` | WGS84 위도·경도. 반드시 함께 입력 |
| `radius_m` | 중심점에서의 최대 직선거리(미터). `lat`, `lon` 필요 |
| `sort` | `name`(기본) 또는 `distance`. 거리순은 `lat`, `lon` 필요 |
| `limit`, `offset` | 기본 `50`, `0`. `limit`은 1~200 |

예시:

```http
GET /api/hospitals?region_code=3114000000&include_children=true&category_code=G009&limit=20
GET /api/facilities?lat=35.548238&lon=129.307011&radius_m=3000&sort=distance
GET /api/hospitals/A1700023?lat=35.548238&lon=129.307011
```

목록 응답 형태:

```json
{
  "total": 529,
  "limit": 2,
  "offset": 0,
  "without_coordinates": 0,
  "radius_excluded_without_coordinates": 0,
  "distance_type": null,
  "items": [
    {
      "id": "A1700023",
      "kind": "hospital",
      "rdf_uri": "https://example.org/safeon/hospital/A1700023",
      "name": "(의)내경의료재단울산제일병원",
      "name_norm": "내경의료재단울산제일병원",
      "road_address": "울산광역시 남구 남산로354번길 26",
      "parcel_address": "울산광역시 남구 신정동 1409-3",
      "latitude": 35.548238,
      "longitude": 129.307011,
      "region_code": "3114010400",
      "region_uri": "https://example.org/safeon/area/3114010400",
      "category_code": "G009",
      "category_name": "응급실운영신고기관",
      "phone": "052-220-3300",
      "phone_2": "052-220-3300",
      "capacity": null,
      "status": null,
      "location_type": null,
      "designated_date": null,
      "source_local_government_uri": null,
      "distance_m": null
    }
  ]
}
```

예시의 `items`는 구조 설명을 위해 1건만 표시했습니다. 실제 `limit=2` 응답은 최대 2건입니다. 상세 응답은 같은 시설 객체 한 건입니다. 원본명 `schema:name`과 비교·검색용 이름 `skos:hiddenLabel`을 구분했습니다. 병원 주소 두 개는 `rdf:Statement`의 `dc:identifier=addr/parcel_addr`로 복원합니다. `phone_2`는 원본의 **전화번호 2**이며 응급실 직통번호로 해석하지 않습니다. 대피소 주소는 각 `schema:PostalAddress`의 설명으로 구분합니다. `designated_date`는 지정일자이며 현재 갱신 시각을 뜻하지 않습니다. 원본에 없는 값은 `null`입니다.

`distance_m`은 GeographicLib의 WGS84 측지선으로 계산한 **직선거리(미터)**입니다. 도보 거리나 이동 시간이 아닙니다. 좌표 없는 시설도 일반 목록과 상세에 남고 `without_coordinates`에 집계됩니다. 반경 조회에서 제외된 좌표 결측 건수는 `radius_excluded_without_coordinates`로 반환합니다.

오류 예시:

```json
{"detail":"lat and lon are required for radius_m or distance sorting"}
```

잘못된 좌표·반경·매개변수는 HTTP 422, 없는 시설 ID는 HTTP 404입니다. FastAPI의 `/docs`에서 모든 매개변수를 확인할 수 있습니다.

## 행정구역과 RDF 검증

시설의 행정구역 URI는 `https://example.org/safeon/area/{10자리 법정동코드}`입니다. 두 시설 RDF는 이미 이 규칙을 사용하고 같은 코드에 같은 URI를 부여합니다. 제공 원본은 별도 백업 후 `data/`에 담았습니다. `python -m backend.normalize_area_uris`를 실행하면 상위 폴더에 원본을 백업하고, 확인된 10자리 코드에 대해서만 `rdf:about`과 참조 `rdf:resource`를 맞춘 뒤 RDF 파싱·참조 누락을 검사합니다. 이번 데이터에서는 바뀐 속성이 0개였습니다. 결과는 `backend/area-uri-report.json`입니다.

재난문자 수신지역의 `ea:code`는 1~5자리 원본 식별자로, 법정동코드가 아닙니다. 재난문자 URI `https://example.org/emergency-alerts/id/region/{source-id}`는 임의 변환하지 않았습니다. 팀원이 공통 지역 조회를 구현하려면 검증된 법정동 대응표가 필요합니다.

지역 하위 포함 조회는 10자리 코드의 시·도(앞 2자리), 시·군·구(앞 5자리), 읍·면·동(전체)를 구분합니다. 시 안에 별도 구 코드가 있는 경우에는 기존 `assets/catalog.js`의 전체 지역명 계층도 함께 사용합니다. 이 카탈로그에 없는 상하관계를 추측해 확장하지 않습니다.

```powershell
python -m backend.validate
python -m backend.smoke_check
```

검증 보고서: `backend/validation-report.json`. RDF 파서 로딩, 시설 수, 식별자 중복, 필수 ID·이름·지역 연결, 좌표 범위, 행정구역 코드·URI 및 참조를 확인합니다. `issues`에는 최대 250개의 파일·대상 예시가 기록되고 `counts`에 전체 문제 수가 남습니다. 실제 파일에는 좌표 결측 시설이 없으며, 결측 시설 유지 동작은 별도 합성 객체로 확인합니다.

## 팀원 확장 위치

- `backend/main.py`: 서버 진입점과 라우터 등록. 재난문자·통계 라우터를 여기서 추가.
- `backend/rdf_store.py`: 서버 시작 시 공유 RDFLib Dataset. `store.graph("alerts")`로 재난문자 그래프 접근. 요청마다 XML을 다시 파싱하지 않음.
- `backend/facilities.py`: 시설 RDF 필드 매핑.
- `backend/regions.py`: 시설 법정동 URI와 확인된 지역 계층.
- `backend/api/facilities.py`: 시설 조회 API. 재난문자 라우터는 `backend/api/alerts.py`, 통계는 `backend/api/statistics.py`로 분리 가능.
- `backend/normalize_area_uris.py`: 원본 백업과 확인된 지역 URI 정규화·재검증.

재난문자 목록·상세, 필터, 통계와 기존 프론트 전체 API 연결은 포함하지 않았습니다. 현재 시설정보를 과거 시점의 실제 운영상태로 해석하면 안 됩니다.
