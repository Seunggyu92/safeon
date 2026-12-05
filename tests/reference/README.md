# 독립 검증용 참고 코드

`safeon-core.js`는 제공된 `SafeOn_시각화_소스와검증/source/core.js`의 수정 없는 사본입니다. 시각화의 K1 지역 포함 관계·중복 제거와 K2 Haversine 결과를 현재 API와 독립적으로 비교하기 위해 포함합니다. 실제 웹은 `backend/connections.py`의 공유 인덱스와 기존 GeographicLib WGS84 거리를 사용합니다.
