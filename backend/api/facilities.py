"""Facility endpoints; alert and statistics routes are intentionally separate."""

import math
import unicodedata
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from geographiclib.geodesic import Geodesic

from ..facilities import Facility
from ..rdf_store import RDFStore
from ..regions import CODE_RE, within_region


router = APIRouter(prefix="/api", tags=["facilities"])


def get_store(request: Request) -> RDFStore:
    return request.app.state.rdf_store


def _origin(lat: float | None, lon: float | None, radius_m: float | None,
            sort: str) -> tuple[float, float] | None:
    if (lat is None) != (lon is None):
        raise HTTPException(422, detail="lat and lon must be supplied together")
    if lat is not None and not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        raise HTTPException(422, detail="Invalid WGS84 latitude or longitude")
    if radius_m is not None and (not math.isfinite(radius_m) or radius_m <= 0):
        raise HTTPException(422, detail="radius_m must be a positive finite number")
    if lat is None and (radius_m is not None or sort == "distance"):
        raise HTTPException(422, detail="lat and lon are required for radius_m or distance sorting")
    return (lat, lon) if lat is not None and lon is not None else None


def _key(text: str | None) -> str:
    return "".join(unicodedata.normalize("NFKC", text or "").casefold().split())


def _distance(origin: tuple[float, float], row: Facility) -> float | None:
    if row.latitude is None or row.longitude is None:
        return None
    if not (-90 <= row.latitude <= 90 and -180 <= row.longitude <= 180):
        return None
    return Geodesic.WGS84.Inverse(origin[0], origin[1], row.latitude, row.longitude)["s12"]


def _list(
    store: RDFStore, kind: str | None, q: str | None, region_code: str | None,
    include_children: bool, category_code: str | None, category: str | None,
    status: str | None, lat: float | None, lon: float | None,
    radius_m: float | None, sort: str, limit: int, offset: int,
    bounds: tuple[float, float, float, float] | None = None,
) -> dict:
    origin = _origin(lat, lon, radius_m, sort)
    if region_code and not CODE_RE.fullmatch(region_code):
        raise HTTPException(422, detail="region_code must be a 10-digit legal-dong code")
    if kind == "hospital" and status is not None:
        raise HTTPException(422, detail="status applies only to shelters")
    if kind == "shelter" and category_code is not None:
        raise HTTPException(422, detail="category_code applies only to hospitals")
    query = _key(q)
    rows = []
    without_coordinates = 0
    for row in store.facilities:
        if kind and row.kind != kind:
            continue
        if region_code and not within_region(row.region_code, region_code, include_children, store.region_names):
            continue
        if category_code and row.category_code != category_code:
            continue
        if category and row.category_name != category:
            continue
        if status and row.status != status:
            continue
        if query and query not in _key(" ".join(filter(None, (
            row.name, row.name_norm, row.road_address, row.parcel_address)))):
            continue
        if row.latitude is None or row.longitude is None:
            without_coordinates += 1
        if bounds is not None:
            west, south, east, north = bounds
            if row.latitude is None or row.longitude is None or not south <= row.latitude <= north:
                continue
            if west <= east:
                if not west <= row.longitude <= east:
                    continue
            elif not (row.longitude >= west or row.longitude <= east):
                continue
        distance = _distance(origin, row) if origin else None
        if radius_m is not None and (distance is None or distance > radius_m):
            continue
        rows.append((row, distance))
    if sort == "distance":
        rows.sort(key=lambda item: (item[1] is None, item[1] or 0, item[0].id or ""))
    else:
        rows.sort(key=lambda item: ((item[0].name or "").casefold(), item[0].id or ""))
    return {
        "total": len(rows), "limit": limit, "offset": offset,
        "without_coordinates": without_coordinates,
        "radius_excluded_without_coordinates": without_coordinates if radius_m is not None else 0,
        "distance_type": "WGS84_geodesic_straight_line" if origin else None,
        "items": [row.json(distance) for row, distance in rows[offset:offset + limit]],
    }


@router.get("/facilities/map")
def map_facilities(
    west: float = Query(ge=-180, le=180), south: float = Query(ge=-90, le=90),
    east: float = Query(ge=-180, le=180), north: float = Query(ge=-90, le=90),
    kind: Literal["hospital", "shelter"] | None = None,
    q: str | None = None, region_code: str | None = None, include_children: bool = True,
    status: str | None = None, lat: float | None = None, lon: float | None = None,
    radius_m: float | None = None, store: RDFStore = Depends(get_store),
):
    """Every matching coordinate in the viewport, independently of list pagination.

    The frontend groups nearby points; no facility is dropped by a marker cap.
    For a combined map the operating-status condition applies only to shelters.
    """
    if not all(math.isfinite(v) for v in (west, south, east, north)) or south > north:
        raise HTTPException(422, detail="Invalid map bounds")
    _origin(lat, lon, radius_m, "name")
    items = []
    kinds = (kind,) if kind else ("hospital", "shelter")
    for selected_kind in kinds:
        result = _list(store, selected_kind, q, region_code, include_children, None, None,
                       status if selected_kind == "shelter" else None, lat, lon, radius_m,
                       "name", len(store.facilities), 0, bounds=(west, south, east, north))
        items.extend({key: row[key] for key in (
            "id", "kind", "name", "road_address", "parcel_address", "region_code",
            "latitude", "longitude", "distance_m",
        )} for row in result["items"])
    return {"total": len(items), "items": items,
            "bounds": {"west": west, "south": south, "east": east, "north": north}}


def _common(
    store: RDFStore, kind: str | None,
    q: str | None, region_code: str | None, include_children: bool,
    category_code: str | None, category: str | None, status: str | None,
    lat: float | None, lon: float | None, radius_m: float | None,
    sort: str, limit: int, offset: int,
) -> dict:
    return _list(store, kind, q, region_code, include_children, category_code,
                 category, status, lat, lon, radius_m, sort, limit, offset)


@router.get("/facilities")
def list_facilities(
    kind: Literal["hospital", "shelter"] | None = None,
    q: str | None = None, region_code: str | None = None,
    include_children: bool = True, category_code: str | None = None,
    category: str | None = None, status: str | None = None,
    lat: float | None = None, lon: float | None = None,
    radius_m: float | None = None, sort: Literal["name", "distance"] = "name",
    limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
    store: RDFStore = Depends(get_store),
):
    return _common(store, kind, q, region_code, include_children, category_code,
                   category, status, lat, lon, radius_m, sort, limit, offset)


@router.get("/hospitals")
def list_hospitals(
    q: str | None = None, region_code: str | None = None,
    include_children: bool = True, category_code: str | None = None,
    category: str | None = None, lat: float | None = None, lon: float | None = None,
    radius_m: float | None = None, sort: Literal["name", "distance"] = "name",
    limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
    store: RDFStore = Depends(get_store),
):
    return _common(store, "hospital", q, region_code, include_children,
                   category_code, category, None, lat, lon, radius_m, sort, limit, offset)


@router.get("/shelters")
def list_shelters(
    q: str | None = None, region_code: str | None = None,
    include_children: bool = True, category: str | None = None,
    status: str | None = None, lat: float | None = None, lon: float | None = None,
    radius_m: float | None = None, sort: Literal["name", "distance"] = "name",
    limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
    store: RDFStore = Depends(get_store),
):
    return _common(store, "shelter", q, region_code, include_children,
                   None, category, status, lat, lon, radius_m, sort, limit, offset)


def _detail(store: RDFStore, kind: str, facility_id: str,
            lat: float | None, lon: float | None) -> dict:
    origin = _origin(lat, lon, None, "name")
    row = store.by_key.get((kind, facility_id))
    if row is None:
        raise HTTPException(404, detail=f"{kind} facility not found: {facility_id}")
    return row.json(_distance(origin, row) if origin else None)


@router.get("/hospitals/{facility_id}")
def hospital_detail(facility_id: str, lat: float | None = None,
                    lon: float | None = None, store: RDFStore = Depends(get_store)):
    return _detail(store, "hospital", facility_id, lat, lon)


@router.get("/shelters/{facility_id}")
def shelter_detail(facility_id: str, lat: float | None = None,
                   lon: float | None = None, store: RDFStore = Depends(get_store)):
    return _detail(store, "shelter", facility_id, lat, lon)
