from datetime import date
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Query, Request

from ..alerts import AlertFilter, TIME_POLICY

router=APIRouter(prefix='/api/alerts',tags=['alerts'])


def get_index(request: Request):
    return request.app.state.alert_index


def alert_filters(q: str='', region_code: str | None=Query(None,pattern=r'^[0-9]{10}$'),
                  include_children: bool=True, start_date: date | None=None, end_date: date | None=None,
                  disaster_type: str | None=None, emergency_level: str | None=None,
                  view: Literal['all','map']='all'):
    if start_date and end_date and start_date>end_date:
        raise HTTPException(422,detail='start_date must be on or before end_date')
    return AlertFilter(q,region_code,include_children,start_date,end_date,disaster_type,emergency_level,view)


@router.get('')
def list_alerts(filters: AlertFilter=Depends(alert_filters), index=Depends(get_index),
                sort: Literal['created_desc','created_asc']='created_desc',
                limit: int=Query(36,ge=1,le=200), offset: int=Query(0,ge=0)):
    rows=index.select(filters)
    if sort=='created_asc': rows=tuple(reversed(rows))
    return {'total':len(rows),'limit':limit,'offset':offset,'items':rows[offset:offset+limit],
            'time_policy':TIME_POLICY}


@router.get('/metadata')
def alert_metadata(index=Depends(get_index)):
    return index.metadata()


@router.get('/{message_id}')
def alert_detail(message_id: str,index=Depends(get_index)):
    if message_id not in index.by_id: raise HTTPException(404,detail='Alert message not found')
    return index.by_id[message_id]
