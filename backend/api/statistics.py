from fastapi import APIRouter, Depends
from .alerts import alert_filters, get_index
from ..alerts import AlertFilter, TIME_POLICY
from ..alert_statistics import statistics

router=APIRouter(prefix='/api/statistics',tags=['statistics'])


@router.get('/alerts')
def alert_statistics(filters: AlertFilter=Depends(alert_filters), index=Depends(get_index)):
    return {**statistics(index,filters),'time_policy':TIME_POLICY}
