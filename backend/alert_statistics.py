"""Statistics over the SAME immutable selection as the alert list API."""
from collections import defaultdict
from datetime import date


def statistics(index, filters):
    rows=index.select(filters)
    monthly=defaultdict(set); types=defaultdict(set); regions=defaultdict(set)
    unlinked_ids=set(); unlinked_entries=0; missing_dates=set()
    for row in rows:
        ident=row['id']; dt=index.times[ident]
        if dt: monthly[dt.strftime('%Y-%m')].add(ident)
        else: missing_dates.add(ident)
        typ=row['disaster_type'] or {}
        types[(typ.get('code'),typ.get('name'))].add(ident)
        # A message contributes ONCE to each ancestor, even with sibling targets.
        rollups=set()
        for code in index.legal_codes[ident]:
            rollups.update(index.hierarchy.ancestors.get(code,{code}))
        for code in rollups:
            if not filters.region_code or index.hierarchy.within(code,filters.region_code,filters.include_children):
                regions[code].add(ident)
        unresolved=[r for r in row['recipient_regions'] if r['connection_status']!='linked']
        if unresolved or not row['recipient_regions']: unlinked_ids.add(ident)
        unlinked_entries+=len(unresolved)
    months=[]
    start=max(index.start,filters.start_date or index.start) if index.start else None
    end=min(index.end,filters.end_date or index.end) if index.end else None
    if start and end and start<=end:
        cursor=start.replace(day=1)
        while cursor<=end:
            month=cursor.strftime('%Y-%m'); observed=month in index.observed_months
            months.append({'month':month,'count':len(monthly[month]) if observed else None,
                           'has_source_records':observed, 'complete_calendar_month':False})
            cursor=date(cursor.year+(cursor.month==12),cursor.month%12+1,1)
    return {'total':len(rows), 'monthly':months,
            'by_disaster_type':[{'code':c,'name':n,'count':len(ids)}
                                for (c,n),ids in sorted(types.items(),key=lambda v:(-len(v[1]),v[0][0] or ''))],
            'by_region':[{'code':c,'name':index.hierarchy.names.get(c),'count':len(regions[c])}
                         for c in sorted(index.available_codes)
                         if not filters.region_code or index.hierarchy.within(c,filters.region_code,filters.include_children)],
            'unlinked_message_count':len(unlinked_ids), 'unlinked_recipient_entry_count':unlinked_entries,
            'missing_created_at_count':len(missing_dates),
            'observed_start':str(index.start) if index.start else None,
            'observed_end':str(index.end) if index.end else None,
            'coverage_complete':False,
            'requested_outside_observed_range':bool(index.start and index.end and (
                (filters.start_date and filters.start_date<index.start) or (filters.end_date and filters.end_date>index.end))),
            'count_basis':'distinct message ID per bucket; region sums are not a national total',
            'region_basis':'recipient legal area and verified descendants; no inferred ancestor broadcasts'}
