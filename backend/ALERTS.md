# 현재 JSON-LD 재난문자 및 지도

문자 입력은 `data/긴급재난문자_정제완료.jsonld`입니다. `koso:legalDongCode` 목록을 사용하며 이름을 추측해서 코드를 재지정하지 않습니다. `koso:isUsableForMap`의 JSON-LD boolean을 활용 가능 필터로 사용합니다. 수신지역 코드·이름·원본 ID 목록의 길이가 다르거나 코드 형식이 잘못되면 로딩 오류로 알립니다.

## 지도와 통계의 조건

- 목록과 우측 통계는 선택 지역을 포함한 같은 필터를 사용합니다.
- 전국 비교 지도는 지역 선택 조건만 제외합니다. 검색·기간·재난 유형·긴급등급·문자 활용 범위는 그대로 적용합니다.
- 지역을 눌러도 전국 지도 247개 경계의 건수와 색상 구간이 유지되며 목록과 우측 통계만 선택 지역으로 좁혀집니다.
- 색상 구간은 지도에 표시되고 연결이 확인된 시·군·구의 건수만으로 계산합니다. 시·도 합계와 지도에 없는 지역은 제외합니다.
- 각 지역과 확인된 하위 수신지역의 문자 ID를 중복 제거해 집계합니다. 여러 하위 지역이 같은 문자를 받아도 상위 지역에는 한 번만 더합니다. 상위 지역 발송을 모든 하위 지역에 임의 배분하지 않습니다.
- 필터 변경 시 요청 취소와 버전 검사로 오래된 목록·통계·지도 응답을 차단합니다. API 오류 시 정적 데이터로 대체하지 않습니다.

## 검증

```powershell
.\.venv\Scripts\python.exe -m backend.test_jsonld
node --test tests/alert-map.test.cjs
# 실제 API 실행 상태에서
.\.venv\Scripts\python.exe -m backend.verify_jsonld
```

현재 결과는 `reports/jsonld/verification.json`, 화면 확인 기록은 `reports/jsonld/verification.md`에 있습니다. 이전 XML 입력용 정규화·검증 스크립트와 `reports/alerts/` 기록은 현재 JSON-LD 실행 절차에 사용하지 않습니다.
