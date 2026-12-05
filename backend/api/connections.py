from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from ..alerts import AlertFilter
from ..connections import code_scope, csv_stream
from .alerts import alert_filters

router = APIRouter(prefix="/api/connections", tags=["connections"])


def get_index(request: Request):
    return request.app.state.connection_index


@router.get("/metadata")
def metadata(index=Depends(get_index)):
    return index.metadata()


@router.get("")
def summary(filters: AlertFilter = Depends(alert_filters), active_only: bool = True,
            alert_id: str | None = None, index=Depends(get_index)):
    return index.summary(filters, active_only, alert_id)


@router.get("/records")
def records(entity: Literal["alerts", "hospitals", "shelters"], filters: AlertFilter = Depends(alert_filters),
            active_only: bool = True, alert_id: str | None = None, drill_code: str | None = None,
            limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0), index=Depends(get_index)):
    if drill_code and not code_scope(drill_code):
        raise HTTPException(422, "탐색 지역은 10자리 법정동코드여야 합니다.")
    selection = index.selection(filters, active_only, alert_id)
    rows = index.members(selection, entity, drill_code)
    return {"total": len(rows), "limit": limit, "offset": offset,
            "items": list(rows[offset:offset + limit]) if entity == "alerts" else [r.json() for r in rows[offset:offset + limit]]}


@router.get("/evidence")
def evidence(kind: Literal["hospital", "shelter"], facility_id: str, filters: AlertFilter = Depends(alert_filters),
             active_only: bool = True, alert_id: str | None = None, limit: int = Query(50, ge=1, le=200),
             offset: int = Query(0, ge=0), index=Depends(get_index)):
    facility = index.facilities.get((kind, facility_id))
    if not facility:
        raise HTTPException(404, "시설이 없습니다.")
    selection = index.selection(filters, active_only, alert_id)
    if (kind, facility_id) not in {(f.kind, f.id) for f in selection.facilities}:
        return {"total": 0, "items": [], "limit": limit, "offset": offset}
    rows = list(index.evidence(selection, facility))
    return {"total": len(rows), "items": rows[offset:offset + limit], "limit": limit, "offset": offset}


@router.get("/facility-search")
def facility_search(q: str = "", kind: Literal["hospital", "shelter"] | None = None,
                    limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0), index=Depends(get_index)):
    from ..alerts import key
    needle = key(q)
    rows = [f for k, f in index.facilities.items() if (not kind or f.kind == kind) and needle in index.search_facilities[k]]
    rows.sort(key=lambda f: (f.name or "", f.kind, f.id))
    return {"total": len(rows), "items": [f.json() for f in rows[offset:offset + limit]]}


@router.get("/nearby")
def nearby(kind: Literal["hospital", "shelter"], facility_id: str, radius_m: float = Query(500, ge=1, le=500000),
           active_only: bool = True, limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0), index=Depends(get_index)):
    try:
        source, rows, valid, missing = index.nearby(kind, facility_id, radius_m, active_only)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"source": source.json(), "total": len(rows), "radius_m": radius_m,
            "source_has_coordinates": valid, "excluded_without_coordinates": missing,
            "distance_type": "WGS84_geodesic_straight_line",
            "items": [{"facility": f.json(meters), "distance_m": round(meters, 2)} for f, meters in rows[offset:offset + limit]]}


@router.get("/record/{kind}/{ident}")
def record(kind: Literal["alert", "hospital", "shelter"], ident: str, index=Depends(get_index)):
    try:
        return index.record(kind, ident)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/nearby/map")
def nearby_map(kind: Literal["hospital", "shelter"], facility_id: str, radius_m: float = Query(10000, ge=1, le=500000),
               active_only: bool = True, index=Depends(get_index)):
    try:
        source, rows, valid, missing = index.nearby(kind, facility_id, radius_m, active_only)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    # The map has every target, independent of the paginated record list.
    return {"source": source.json(), "total": len(rows), "radius_m": radius_m,
            "source_has_coordinates": valid, "excluded_without_coordinates": missing,
            "items": [{"id": f.id, "kind": f.kind, "name": f.name, "latitude": f.latitude,
                       "longitude": f.longitude, "distance_m": round(meters, 2)} for f, meters in rows]}


@router.get("/export.csv")
def export(mode: Literal["K1", "K2"] = "K1", filters: AlertFilter = Depends(alert_filters), active_only: bool = True,
           alert_id: str | None = None, kind: Literal["hospital", "shelter"] | None = None, facility_id: str | None = None,
           radius_m: float = Query(500, ge=1, le=500000), index=Depends(get_index)):
    if mode == "K1":
        rows = index.csv_rows(filters, active_only, alert_id)
    else:
        if not kind or not facility_id:
            raise HTTPException(422, "K2 기준 시설이 필요합니다.")
        try:
            source, pairs, _, _ = index.nearby(kind, facility_id, radius_m, active_only)
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        def pairs_csv():
            yield ["relation", "source_kind", "source_id", "source_name", "target_kind", "target_id", "target_name", "distance_m", "evidence"]
            for target, meters in pairs:
                yield ["K2", source.kind, source.id, source.name, target.kind, target.id, target.name,
                       round(meters, 2), "WGS84 좌표 간 직선거리; 행정구역 제한 없음"]
        rows = pairs_csv()
    return StreamingResponse(csv_stream(rows), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="SafeOn_{mode}_connections.csv"'})
