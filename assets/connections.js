(function () {
  'use strict';
  const el = (id) => document.getElementById(id);
  const E = (value = '') => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const N = (value) => new Intl.NumberFormat('ko-KR').format(value);
  const names = {alerts:'재난문자',hospitals:'병원',shelters:'대피시설',alert:'재난문자',hospital:'병원',shelter:'대피시설',region:'지역'};
  const colors = {alert:'#b57433',region:'#54796b',hospital:'#265ec9',shelter:'#007c60'};
  const C = {mode:'K1',view:'graph',entity:'alerts',drill:null,detailGraph:false,ready:false,boot:null,
    generation:0,inspectorGeneration:0,params:{},loaded:{},source:null,searchOffset:0,sourceRows:[],nodes:[],edges:[],codeLimit:12,world:{width:1250,height:550}};
  let inputTimer;
  const svg = el('conn-diagram');
  const NS = 'http://www.w3.org/2000/svg';
  function status(text, error=false) { el('conn-status').textContent=text; el('conn-status').classList.toggle('error',error); }
  function appliedParams() { return {...C.params}; }
  function setInspector(html) { el('conn-inspector').innerHTML=html; }
  function emptyData() { C.loaded={alerts:{items:[],total:0},hospitals:{items:[],total:0},shelters:{items:[],total:0}}; }
  emptyData();

  async function boot() {
    if(C.ready)return;
    if(C.boot)return C.boot;
    status('JSON-LD 데이터와 연결 정보를 불러오는 중…');
    C.boot=Promise.all([apiGet('/api/connections/metadata'),apiLoadMessages()]).then(([metadata])=>{
      C.metadata=metadata;
      el('conn-region').replaceChildren(new Option('전국',''),...metadata.regions.map(r=>new Option(r.name||r.code,r.code)));
      el('conn-type').replaceChildren(new Option('모든 재난유형',''),...(apiMetadata?.disaster_types||[]).map(t=>new Option(t.name||t.code,t.code)));
      el('conn-sources').innerHTML='<strong>현재 읽은 JSON-LD</strong>'+metadata.sources.map(s=>`<div>${E(names[s.kind])} ${N(s.records)}건</div>`).join('')+`<div>지도 활용 대상 ${N(metadata.counts.usable_alerts)}건</div>`;
      C.ready=true;
      renderTypePicker();
    }).catch(error=>{C.boot=null;status(error.message,true);throw error;});
    return C.boot;
  }

  window.renderConnections=function () {
    if(!C.started){C.started=true;boot().then(()=>run()).catch(()=>{C.started=false;});}
    else if(C.mode==='K2')requestAnimationFrame(()=>C.geoMap?.invalidateSize({pan:false}));
  };

  function readParams() {
    const from=el('conn-from').value,to=el('conn-to').value;
    if(from&&to&&from>to)throw new Error('시작일을 종료일과 같거나 이른 날짜로 선택해 주세요.');
    return {region_code:el('conn-region').value||null,q:el('conn-query').value,
      disaster_type:el('conn-type').value,view:el('conn-scope').value,start_date:from,end_date:to,
      alert_id:el('conn-alert-id').value.trim()||null,active_only:el('conn-active').checked};
  }

  function changeMode(mode) {
    C.mode=mode;C.entity=mode==='K1'?'alerts':'nearby';
    el('conn-k1-controls').hidden=mode!=='K1';el('conn-k2-controls').hidden=mode!=='K2';
    el('conn-type-picker').hidden=el('conn-alert-picker').hidden=mode!=='K1';el('conn-k2-map-section').hidden=mode!=='K2';
    if(mode==='K2'){setupNearbyMap();requestAnimationFrame(()=>C.geoMap.invalidateSize({pan:false}));}
    el('conn-mode').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.connMode===mode)));
    run();
  }

  async function run() {
    clearTimeout(inputTimer);
    const generation=++C.generation;
    ++C.inspectorGeneration;C.controller?.abort();C.controller=new AbortController();
    C.summary=null;C.nearby=null;C.mapData=null;C.drill=null;C.detailGraph=false;C.codeLimit=12;emptyData();
    C.mapMarkers?.clearLayers();C.mapLinks?.clearLayers();C.mapRadius?.clearLayers();
    C.mapSelected?.clearLayers();C.mapCircle=null;
    el('conn-map-status').textContent='기준 시설을 선택하면 반경 안의 전체 시설을 지도에서 볼 수 있어요.';
    el('conn-summary').replaceChildren();el('conn-trend').replaceChildren();
    setInspector('<p class="connection-help">노드 또는 연결선을 선택해 기록과 근거를 확인하세요.</p>');
    el('conn-svg').disabled=el('conn-csv').disabled=true;
    buildModel();renderRecords();renderCodes();renderTypePicker();
    try {
      await boot();if(generation!==C.generation)return;
      C.params=C.mode==='K1'?readParams():{};
      if(C.mode==='K2'){
        if(!C.source){status('기준 시설을 검색해 선택해 주세요.');buildModel();renderRecords();return;}
        const radius=Number(el('conn-radius').value);
        if(!Number.isFinite(radius)||radius<1||radius>500000)throw new Error('직선거리 반경은 1~500,000m로 입력해 주세요.');
        C.params={kind:C.source.kind,facility_id:C.source.id,radius_m:radius,active_only:el('conn-active').checked};
        status('행정구역 제한 없이 주변 시설을 계산하는 중…');
        const [data,mapData]=await Promise.all([
          apiGet('/api/connections/nearby',{...C.params,limit:50},C.controller.signal),
          apiGet('/api/connections/nearby/map',C.params,C.controller.signal)]);
        if(generation!==C.generation)return;
        C.nearby=data;C.mapData=mapData;C.loaded.nearby={items:data.items,total:data.total};
        renderNearbyMap();
        status(data.source_has_coordinates?'WGS84 좌표 간 직선거리 · 거리순':'기준 시설의 좌표가 없어 거리를 계산할 수 없어요.');
      }else{
        status('현재 조건의 전체 문자와 연결 시설을 계산하는 중…');
        const data=await apiGet('/api/connections',C.params,C.controller.signal);
        if(generation!==C.generation)return;
        C.summary=data;
        if(data.selected_alert){C.detailGraph=true;C.codeLimit=Math.max(12,data.recipient_regions.length);}
        await Promise.all([loadMembers(generation),loadAlertChoices(false,generation)]);
        if(generation!==C.generation)return;
        status(data.summary.alerts?`검색 조건 전체 ${N(data.summary.alerts)}건 기준 · 시설은 종류+ID로 중복 제거`:'조건에 맞는 재난문자가 없어요. 지역·기간·유형·일련번호를 확인해 주세요.');
      }
      renderSummary();buildModel();renderRecords();renderTrend();renderCodes();renderTypePicker();
      el('conn-svg').disabled=el('conn-csv').disabled=false;
    }catch(error){if(generation!==C.generation||error.name==='AbortError')return;status(error.message,true);emptyData();buildModel();renderRecords();}
  }

  async function loadMembers(generation=C.generation) {
    const results=await Promise.all(['alerts','hospitals','shelters'].map(entity=>
      apiGet('/api/connections/records',{...appliedParams(),entity,drill_code:C.drill,limit:25},C.controller.signal)));
    if(generation!==C.generation)return;
    ['alerts','hospitals','shelters'].forEach((entity,i)=>{C.loaded[entity]=results[i];});
  }

  async function explore(code) {
    const generation=++C.generation;++C.inspectorGeneration;C.controller?.abort();C.controller=new AbortController();
    C.drill=code;C.detailGraph=Boolean(code);status('지역 안의 전체 구성 기록을 불러오는 중…');
    try{await loadMembers(generation);if(generation!==C.generation)return;buildModel();renderRecords();status('지역 집계와 개별 기록을 함께 확인할 수 있어요. 더 펼치기로 나머지 기록을 확인하세요.');}
    catch(error){if(generation===C.generation&&error.name!=='AbortError')status(error.message,true);}
  }

  function renderSummary() {
    const s=C.mode==='K1'?C.summary.summary:{alerts:null,hospitals:C.source.kind==='shelter'?C.nearby.total:1,shelters:C.source.kind==='hospital'?C.nearby.total:1,recipient_codes:null};
    const cards=C.mode==='K1'?[['alerts','재난문자',s.alerts,'건'],['hospitals','연결 병원',s.hospitals,'개'],['shelters','연결 대피시설',s.shelters,'개'],['regions','수신지역 코드',s.recipient_codes,'개']]
      :[['source','기준 시설',1,'개'],['nearby','반경 안의 시설',C.nearby.total,'개'],['radius','직선거리 반경',C.params.radius_m,'m'],['missing','좌표 누락 제외',C.nearby.excluded_without_coordinates,'개']];
    el('conn-summary').innerHTML=cards.map(([entity,title,n,unit])=>`<button type="button" data-conn-entity="${entity}"><span>${title}</span><strong>${N(n)}<small>${unit}</small></strong></button>`).join('');
    el('conn-title').textContent=C.mode==='K1'?'재난유형에서 안전시설까지':'시설과 주변 안전시설';
  }

  function selectedTypeName(){return C.summary?.selected_alert?.disaster_type?.name||el('conn-type').selectedOptions[0]?.textContent||'모든 재난유형';}
  function renderTypePicker(){
    el('conn-type-picker').hidden=el('conn-alert-picker').hidden=C.mode!=='K1';
    const types=apiMetadata?.disaster_types||[];
    el('conn-type-options').innerHTML=[{code:'',name:'전체 유형'},...types].map(t=>`<button type="button" data-conn-type="${E(t.code)}" aria-pressed="${el('conn-type').value===t.code}">${E(t.name||t.code)}</button>`).join('');
    el('conn-flow-caption').textContent=C.mode==='K1'?(C.summary?.selected_alert?`3. 문자 ${C.summary.selected_alert.id} → 실제 수신 법정동코드 각각 → 병원·대피소`:`3. ${selectedTypeName()} 전체 문자 집계 · 개별 문자를 고르면 그 문자의 연결만 표시`):'K2 · 지도와 같은 조건의 시설 연결도';
  }
  function selectType(code){el('conn-type').value=code;el('conn-alert-id').value='';C.entity='alerts';run();}
  async function loadAlertChoices(more=false,generation=C.generation){
    const old=more?C.alertChoices?.items||[]:[],data=await apiGet('/api/connections/records',{...C.params,alert_id:null,entity:'alerts',limit:50,offset:old.length},C.controller.signal);
    if(generation!==C.generation)return;C.alertChoices={total:data.total,items:[...old,...data.items]};
    const selected=C.summary?.selected_alert,rows=C.alertChoices.items,options=selected&&!rows.some(r=>r.id===selected.id)?[selected,...rows]:rows;
    el('conn-alert-choice').replaceChildren(new Option(`전체 ${N(data.total)}건 집계`,''),...options.map(r=>new Option(`SN ${r.id} · ${r.created_at||'시각 미제공'} · ${(r.body||'').slice(0,110)}`,r.id)));
    el('conn-alert-choice').value=selected?.id||'';el('conn-alert-choice-count').textContent=`${selectedTypeName()} ${N(data.total)}건 중 ${N(rows.length)}건 목록 · 문자를 고르면 해당 문자 원본의 지역 코드들을 각각 보여줍니다.`;
    el('conn-alert-choice-more').hidden=rows.length>=data.total;
  }
  async function selectMessage(id){el('conn-alert-id').value=id;C.entity='alerts';await run();if(id&&C.params.alert_id===id&&C.summary?.selected_alert)showRecord('alert',id);}
  function renderCodes(){
    const rows=C.summary?.recipient_regions||[];el('conn-code-panel').hidden=C.mode!=='K1'||!C.summary;
    el('conn-code-count').textContent=`${selectedTypeName()} 문자의 실제 수신 법정동코드 ${N(rows.length)}개 · 코드를 누르면 해당 범위의 문자·병원·대피소를 펼칩니다.`;
    el('conn-code-list').innerHTML=rows.slice(0,C.codeLimit).map(r=>`<button type="button" data-explore-code="${E(r.code)}"><strong>${E(r.name||r.code)}</strong><span>${E(r.code)} · ${E(r.level)} · 문자 ${N(r.alerts)}건 → 병원 ${N(r.hospitals)} · 대피소 ${N(r.shelters)}</span></button>`).join('');
    el('conn-code-more').hidden=rows.length<=C.codeLimit;
  }

  function regionName(code) {return C.metadata?.regions.find(r=>r.code===code)?.name||regions[code]||code;}
  function node(id,kind,label,detail,x,y,record,group) {return{id,kind,label,detail,x,y,record,group};}
  function recordNode(row,entity,i,side,height) {
    const alert=entity==='alerts',kind=alert?'alert':row.kind;
    const label=alert?`SN ${row.id} · ${row.disaster_type?.name||'유형 미제공'}`:row.name||row.id;
    const detail=alert?(row.created_at||''):`${row.id}`;
    return node(`${kind}:${row.id}`,kind,label,detail,side+(i%2)*250,75+Math.floor(i/2)*105,row);
  }
  function buildModel() {
    const nodes=[],edges=[];
    if(C.mode==='K1'&&C.summary){
      const selected=C.summary.selected_alert,facilities=[...C.loaded.hospitals.items,...C.loaded.shelters.items],allCodes=C.summary.recipient_regions||[];
      const within=(code,f)=>Boolean(code.prefix&&String(f.region_code||'').startsWith(code.prefix));
      const codeRows=C.drill?allCodes.filter(r=>r.code===C.drill):allCodes.slice(0,C.codeLimit);
      if(C.detailGraph&&!selected&&!C.drill)for(const r of allCodes)if(facilities.some(f=>within(r,f))&&!codeRows.includes(r))codeRows.push(r);
      const height=Math.max(400,codeRows.length*150, C.detailGraph?Math.ceil(facilities.length/2)*105:0);
      const root=selected?node(`alert:${selected.id}`,'alert',`SN ${selected.id} · ${selected.disaster_type?.name||'유형 미제공'}`,selected.created_at||'',150,height/2,selected):node('all','alert',`${selectedTypeName()} 문자 집계`,`${N(C.summary.summary.alerts)}건 · 개별 문자는 위에서 선택`,150,height/2,null,{entity:'alerts'});
      nodes.push(root);
      codeRows.forEach((r,i)=>{const id=`code:${r.code}`,y=80+i*150;nodes.push(node(id,'region',`K1 · ${r.code}`,r.name||r.level,535,y,null,{code:r.code}));
        edges.push({id:`alert-code:${r.code}`,from:root.id,to:id,rule:'K1',recipient:r,alert:selected});
        if(!C.detailGraph)for(const[kind,entity,x,total]of [['hospital','hospitals',960,r.hospitals],['shelter','shelters',1240,r.shelters]]){
          const target=`code-group:${r.code}:${kind}`;nodes.push(node(target,kind,`${kind==='hospital'?'병원':'대피소'} ${N(total)}개`,'이 코드 범위의 집계 · 눌러 개별 시설',x,y,null,{code:r.code,entity}));
          if(total)edges.push({id:`group:${r.code}:${kind}`,from:id,to:target,rule:'K1',recipient:r,group:{...r,entity}});
        }
      });
      if(C.detailGraph)facilities.forEach((r,i)=>{const n=recordNode(r,r.kind==='hospital'?'hospitals':'shelters',i,970,height);nodes.push(n);for(const code of codeRows)if(within(code,r))edges.push({id:`facility:${code.code}:${n.id}`,from:`code:${code.code}`,to:n.id,rule:'K1',facility:r,recipient:code});});
    }else if(C.mode==='K2'&&C.nearby){
      const rows=C.loaded.nearby.items,height=Math.max(560,Math.ceil(rows.length/2)*105+130),source=C.nearby.source;
      const sourceNode=node(`source:${source.kind}:${source.id}`,source.kind,source.name,`기준 시설 · ${source.id}`,180,height/2,source);
      nodes.push(sourceNode);
      rows.forEach((pair,i)=>{const r=pair.facility,n=recordNode(r,r.kind==='hospital'?'hospitals':'shelters',i,650,height);n.detail=`직선거리 ${N(pair.distance_m)} m`;nodes.push(n);edges.push({id:'distance:'+n.id,from:sourceNode.id,to:n.id,rule:'K2',pair,source});});
    }
    C.nodes=nodes;C.nodeById=new Map(nodes.map(n=>[n.id,n]));C.edges=edges;C.world={width:Math.max(1250,...nodes.map(n=>n.x+160)),height:Math.max(550,...nodes.map(n=>n.y+100))};
    el('conn-breadcrumb').innerHTML=C.mode==='K1'?`<button type="button" data-conn-overview>전체 연결</button>${C.drill?`<span> / 탐색 지역 · ${E(regionName(C.drill))}</span><button type="button" data-conn-map-region>같은 지역 시설 지도 ↗</button><button type="button" data-conn-alert-map>같은 지역 문자 지도 ↗</button>`:''}`:'<span>K2 · 행정구역 제한 없는 직선거리 연결</span>';
    el('conn-diagram-note').textContent=C.mode==='K1'?(C.summary?.selected_alert?`선택 문자 ${C.summary.selected_alert.id}의 실제 수신 법정동코드 ${(C.summary.recipient_regions||[]).length}개를 각각 표시합니다. 시설은 코드 포함 관계가 성립하는 선에만 연결하며 같은 시설은 종류+ID로 한 번만 표시합니다.`:`전체 문자 집계입니다. 개별 문자를 선택하면 그 문자의 수신지역 코드 각각과 연결 시설을 확인할 수 있어요. 코드 ${Math.min(C.codeLimit,C.summary?.recipient_regions?.length||0)}개부터 표시하며 아래 ‘법정동코드 더 보기’로 계속 펼칠 수 있습니다. 코드별 시설 집계는 서로 겹칠 수 있으며 상단 시설 수는 중복 제거한 합집합입니다.`):'지도에는 반경 안의 모든 대상 시설을 표시합니다. 아래 연결도와 목록은 더 펼치기로 전체 개별 기록을 확인합니다. 직선거리는 도로 이동거리·이동시간이 아닙니다.';
    drawDiagram();fit();
  }

  function makeSvg(tag,attrs={},text) {const n=document.createElementNS(NS,tag);Object.entries(attrs).forEach(([k,v])=>n.setAttribute(k,String(v)));if(text!==undefined)n.textContent=text;return n;}
  function edgePath(edge) {const a=C.nodeById.get(edge.from),b=C.nodeById.get(edge.to);if(!a||!b)return '';const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy)||1,ux=dx/length,uy=dy/length;
    const padding=n=>C.view==='boxes'?Math.min(112/Math.max(.001,Math.abs(ux)),40/Math.max(.001,Math.abs(uy))):(n.group?36:27);
    const start=padding(a),end=padding(b)+4;return `M ${a.x+ux*start} ${a.y+uy*start} L ${b.x-ux*end} ${b.y-uy*end}`;}
  function drawDiagram() {
    svg.replaceChildren();
    const boxes=C.view==='boxes';
    svg.parentElement.style.overflow=boxes?'auto':'hidden';
    svg.style.touchAction=boxes?'pan-x pan-y':'none';
    svg.style.width=boxes?`${C.world.width+70}px`:'100%';
    svg.style.height=boxes?`${C.world.height+70}px`:'100%';
    const defs=makeSvg('defs'),arrow=makeSvg('marker',{id:'conn-arrow',viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:7,markerHeight:7,orient:'auto-start-reverse'});arrow.append(makeSvg('path',{d:'M 0 0 L 10 5 L 0 10 z',fill:'#7da28f'}));defs.append(arrow);
    const lineGroup=makeSvg('g'),nodeGroup=makeSvg('g');svg.append(defs,lineGroup,nodeGroup);
    C.edges.forEach(edge=>{const p=makeSvg('path',{d:edgePath(edge),stroke:'#a9c4b7','stroke-width':C.view==='boxes'?2:1.5,fill:'none',class:'conn-edge',tabindex:0,role:'button','aria-label':`${edge.rule} 연결 근거`, 'data-edge':edge.id});
      p.setAttribute('marker-end','url(#conn-arrow)');if(edge.rule==='K2')p.setAttribute('stroke-dasharray','5 4');
      p.append(makeSvg('title',{},`${edge.rule} · 눌러 연결 키와 근거 확인`));p.addEventListener('click',()=>inspectEdge(edge));p.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();inspectEdge(edge);}});lineGroup.append(p);});
    C.nodes.forEach(n=>{
      const group=makeSvg('g',{transform:`translate(${n.x},${n.y})`,class:'conn-node',tabindex:0,role:'button','aria-label':`${names[n.kind]} · ${n.label}`,'data-conn-node':n.id});
      const shape=C.view==='boxes'?makeSvg('rect',{x:-110,y:-37,width:220,height:78,rx:11,fill:'white',stroke:colors[n.kind],'stroke-width':1.5,class:'conn-shape'}):makeSvg('circle',{r:n.group?32:23,fill:colors[n.kind],stroke:'white','stroke-width':3,class:'conn-shape'});
      group.append(shape);
      if(C.view==='boxes')group.append(makeSvg('rect',{x:-110,y:-37,width:5,height:78,rx:2,fill:colors[n.kind]}));
      else group.append(makeSvg('text',{'text-anchor':'middle',y:5,fill:'white','font-size':n.group?15:12,'font-weight':750},n.group?'＋':n.kind==='alert'?'文':n.kind==='hospital'?'＋':'⌂'));
      const y=C.view==='boxes'?-10:50;
      const title=makeSvg('text',{'text-anchor':'middle',y,fill:'#163d2e','font-size':!C.detailGraph&&C.mode==='K1'&&C.view==='graph'?20:13,'font-weight':750});
      const titleText=n.label.length>24?n.label.slice(0,23)+'…':n.label;title.textContent=titleText;
      group.append(title,makeSvg('text',{'text-anchor':'middle',y:y+19,fill:'#547064','font-size':11},n.detail.length>44?n.detail.slice(0,43)+'…':n.detail),makeSvg('title',{},`${n.label}\n${n.detail}`));
      group.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();inspectNode(n);}});nodeGroup.append(group);
    });
    if(!C.nodes.length)svg.append(makeSvg('text',{x:60,y:100,fill:'#547064','font-size':18},C.mode==='K2'?'기준 시설을 선택하면 연결도를 볼 수 있어요.':'검색 조건의 연결 결과가 없습니다.'));
  }
  function applyViewport(){if(C.viewport)svg.setAttribute('viewBox',`${C.viewport.x} ${C.viewport.y} ${C.viewport.width} ${C.viewport.height}`);}
  function diagramBounds(){
    if(!C.nodes.length)return {x:-35,y:-35,width:1320,height:620};
    const x=Math.min(...C.nodes.map(n=>n.x))-155,y=Math.min(...C.nodes.map(n=>n.y))-65;
    return {x,y,width:Math.max(400,Math.max(...C.nodes.map(n=>n.x))+155-x),height:Math.max(300,Math.max(...C.nodes.map(n=>n.y))+100-y)};
  }
  function fit(){C.viewport=diagramBounds();applyViewport();}
  function zoom(factor){if(!C.viewport)return;const v=C.viewport,w=Math.max(150,Math.min(C.world.width*8,v.width*factor)),ratio=w/v.width;C.viewport={x:v.x+(v.width-w)/2,y:v.y+(v.height-v.height*ratio)/2,width:w,height:v.height*ratio};applyViewport();}
  let drag=null;
  svg.addEventListener('pointerdown',event=>{
    if(event.button!==0||!C.viewport)return;
    if(event.target.closest('.conn-edge'))return;
    const target=event.target.closest('[data-conn-node]');
    const point=svg.createSVGPoint();point.x=event.clientX;point.y=event.clientY;
    const inverse=svg.getScreenCTM().inverse(),start=point.matrixTransform(inverse),n=target&&C.nodes.find(n=>n.id===target.dataset.connNode);
    drag={id:event.pointerId,start,inverse,node:n,x:n?.x,y:n?.y,viewport:{...C.viewport},moved:false};svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove',event=>{if(!drag||drag.id!==event.pointerId)return;const p=svg.createSVGPoint();p.x=event.clientX;p.y=event.clientY;const q=p.matrixTransform(drag.inverse),dx=q.x-drag.start.x,dy=q.y-drag.start.y;drag.moved ||= Math.abs(dx)+Math.abs(dy)>4;
    if(drag.node){drag.node.x=drag.x+dx;drag.node.y=drag.y+dy;svg.querySelectorAll('[data-conn-node]').forEach(g=>{if(g.dataset.connNode===drag.node.id)g.setAttribute('transform',`translate(${drag.node.x},${drag.node.y})`);});svg.querySelectorAll('[data-edge]').forEach(p=>{p.setAttribute('d',edgePath(C.edges.find(e=>e.id===p.dataset.edge)));});}
    else{C.viewport={...drag.viewport,x:drag.viewport.x-dx,y:drag.viewport.y-dy};applyViewport();}});
  svg.addEventListener('pointerup',event=>{if(!drag||drag.id!==event.pointerId)return;const d=drag;drag=null;svg.releasePointerCapture(event.pointerId);if(d.node&&!d.moved)inspectNode(d.node);});
  svg.addEventListener('pointercancel',()=>{drag=null;});
  svg.addEventListener('wheel',event=>{if(C.view==='boxes'&&!event.ctrlKey&&!event.metaKey)return;event.preventDefault();zoom(event.deltaY>0?1.12:.89);},{passive:false});

  function inspectNode(n) {if(n.record){if(C.mode==='K2')highlightMapFacility(n.record);showRecord(n.kind,n.record.id);}else if(n.group?.code){C.entity=n.group.entity||'alerts';explore(n.group.code);}else if(n.group?.showCodes)showCodeSummary();else{C.entity=n.group?.entity||'alerts';renderRecords();el('conn-alert-choice').focus();}}
  function showCodeSummary(){const rows=C.summary?.recipient_regions||[];setInspector(`<h4>K1 · ${E(selectedTypeName())} 문자와 법정동코드</h4><p>수신 법정동코드 ${N(rows.length)}개를 시설 소재지 코드와 비교합니다. 상위 지역은 하위 지역 시설을 포함하며 여러 수신지역은 합집합으로 연결합니다.</p>${rows.slice(0,12).map(r=>`<button type="button" class="connection-code-action" data-inspect-region="${E(r.code)}">${E(r.name)} · ${E(r.code)} · 문자 ${N(r.alerts)}건 → 시설 펼치기</button>`).join('')}<p class="connection-help">전체 코드는 연결도 아래 ‘실제 수신 법정동코드별 연결’에서 확인할 수 있어요.</p>`);}
  function inspectEdge(edge) {
    if(edge.aggregate){showCodeSummary();return;}
    if(edge.rule==='K2'){
      const a=edge.source,b=edge.pair.facility;
      setInspector(`<h4>K2 · 시설 간 직선거리</h4>${detailFields([['기준 시설',`${a.name} · ${a.kind}:${a.id}`],['연결 시설',`${b.name} · ${b.kind}:${b.id}`],['기준 좌표',`${a.latitude}, ${a.longitude}`],['연결 좌표',`${b.latitude}, ${b.longitude}`],['직선거리',`${N(edge.pair.distance_m)} m`]])}<p>WGS84 측지선 거리 · 반경 ${N(C.params.radius_m)}m 이내 · 행정구역 제한 없음</p><p class="connection-help">도보·차량 거리나 이동시간이 아닙니다.</p>`);return;
    }
    if(edge.facility){showEvidence(edge.facility);return;}
    if(edge.recipient&&!edge.facility){const r=edge.recipient;setInspector(`<h4>K1 · 실제 수신 법정동코드</h4>${detailFields([['문자',edge.alert?edge.alert.id:`${selectedTypeName()} ${N(C.summary.summary.alerts)}건 집계`],['수신지역',r.name],['실제 수신 코드',r.code],['비교 범위',r.level],['연결 병원',r.hospitals],['연결 대피소',r.shelters]])}<p>원본 문자의 koso:legalDongCode 각각을 시설의 법정동코드와 비교합니다.</p><button type="button" class="connection-button" data-inspect-region="${E(r.code)}">이 코드의 시설 펼치기</button>`);return;}
    if(edge.alert){showRecord('alert',edge.alert.id);return;}
    setInspector(`<h4>K1 · 지역별 집계 연결</h4><p>${E(edge.group.name)} · ${E(edge.group.code)}</p><p class="connection-help">koso:legalDongCode로 해당 지역 수신 문자와 시설을 연결한 집계입니다. 지역을 펼친 뒤 개별 시설의 선을 선택하면 실제 문자 ID·수신지역·시설 ID와 포함 근거를 확인할 수 있어요.</p><button type="button" class="connection-button" data-inspect-region="${edge.group.code}">지역 펼치기</button>`);
  }

  function renderRecords() {
    const entities=C.mode==='K1'?['alerts','hospitals','shelters']:['nearby'];
    if(!entities.includes(C.entity))C.entity=entities[0];
    el('conn-record-tabs').innerHTML=entities.map(entity=>`<button type="button" data-conn-entity="${entity}" aria-pressed="${entity===C.entity}">${names[entity]||'주변 시설'} ${N(C.loaded[entity]?.total||0)}</button>`).join('');
    const data=C.loaded[C.entity]||{items:[],total:0};
    el('conn-record-count').textContent=`전체 ${N(data.total)}${C.entity==='alerts'?'건':'개'} 중 ${N(data.items.length)}개 펼침${data.items.length<data.total?' · 나머지는 더 펼치기로 확인':' · 전체 기록을 펼쳤습니다.'}`;
    el('conn-records').innerHTML=data.items.length?data.items.map(item=>{
      const r=C.entity==='nearby'?item.facility:item,kind=C.entity==='alerts'?'alert':r.kind;
      return `<button type="button" class="connection-record" data-record-kind="${kind}" data-record-id="${E(r.id)}"><strong>${E(kind==='alert'?`SN ${r.id} · ${r.disaster_type?.name||'유형 미제공'}`:r.name||r.id)}</strong><small>${E(kind==='alert'?(r.body||''):r.road_address||r.parcel_address||'주소 미제공')}</small><small>${C.entity==='nearby'?`직선거리 ${N(item.distance_m)} m`:E(kind==='alert'?r.created_at||'':`${r.id} · ${r.region_code||'지역코드 미제공'}`)}</small></button>`;
    }).join(''):'<p class="connection-help">해당 조건의 기록이 없습니다.</p>';
    el('conn-more').hidden=data.items.length>=data.total;
  }

  async function moreRecords() {
    const generation=C.generation,entity=C.entity,data=C.loaded[entity];if(!data)return;
    el('conn-more').disabled=true;
    try{const page=await apiGet(C.mode==='K1'?'/api/connections/records':'/api/connections/nearby',
      {...appliedParams(),entity:C.mode==='K1'?entity:undefined,drill_code:C.drill,limit:50,offset:data.items.length},C.controller.signal);
      if(generation!==C.generation)return;data.items.push(...page.items);C.detailGraph=true;buildModel();renderRecords();}
    catch(error){if(error.name!=='AbortError')status(error.message,true);}finally{el('conn-more').disabled=false;}
  }

  function renderTrend() {
    if(C.mode!=='K1'||!C.summary){el('conn-trend').replaceChildren();return;}
    const rows=C.summary.monthly,max=Math.max(1,...rows.map(r=>r.count||0));
    el('conn-trend').innerHTML='<h3>문자 생성일시 기준 월별 추이 · K4</h3><div class="connection-trend-chart">'+rows.map((r,i)=>`<div style="height:${r.count===null?2:Math.max(2,(r.count||0)/max*90)}px" title="${r.month} · ${r.count===null?'자료 없음':N(r.count)+'건'}">${i%4===0?`<span>${r.month}</span>`:''}</div>`).join('')+'</div><p class="connection-help">기간 필터를 적용한 고유 문자 ID 기준입니다. 시설 운영 시점과 연결하지 않습니다.</p>';
  }

  async function showRecord(kind,id) {
    const version=++C.inspectorGeneration;setInspector('<p>기록을 불러오는 중…</p>');
    try{const data=await apiGet(`/api/connections/record/${kind}/${encodeURIComponent(id)}`);if(version!==C.inspectorGeneration)return;C.inspected=data;
      const r=data.record,fields=kind==='alert'?[['문자 ID',r.id],['생성일시',r.created_at],['재난유형',r.disaster_type?.name],['긴급단계',r.emergency_level?.name],['원문',r.body],['수신지역',r.source_recipient_names]]
        :[['시설 ID',r.id],['도로명주소',r.road_address],['법정동코드',r.region_code],['위도·경도',`${r.latitude}, ${r.longitude}`],...(kind==='hospital'?[['전화번호',r.phone]]:[['최대 수용 인원',r.capacity],['운영상태',r.status],['지상·지하',r.location_type]])];
      const attrs=kind==='alert'?`<button type="button" class="connection-button" data-inspect-one-alert>이 문자만 연결</button><button type="button" class="connection-button secondary" data-inspect-original>재난문자 이력에서 보기 ↗</button>`:`<button type="button" class="connection-button" data-inspect-original>기존 시설 지도·상세 ↗</button><button type="button" class="connection-button secondary" data-inspect-nearby>K2 주변 시설</button>${C.mode==='K1'?'<button type="button" class="connection-button secondary" data-inspect-evidence>K1 연결 근거</button>':''}`;
      setInspector(`<h4>${E(kind==='alert'?`SN ${r.id}`:r.name||r.id)}</h4>${detailFields(fields.filter(([,v])=>v!==null&&v!==undefined&&v!==''))}<div class="connection-inspector-actions">${attrs}</div><p class="connection-help">출처: ${E(data.source_file)}</p><details><summary>원본 JSON-LD 값·어휘</summary><pre>${E(JSON.stringify({'@context':data.context,'@graph':[data.source]},null,2))}</pre></details><p class="connection-help">원본에 별도 객체·클래스를 추가하지 않고 제공된 평면 필드에서 관계를 계산했습니다.</p>`);
    }catch(error){if(version===C.inspectorGeneration)setInspector(`<p>${E(error.message)}</p>`);}
  }

  async function showEvidence(facility,offset=0) {
    const version=++C.inspectorGeneration;
    try{const data=await apiGet('/api/connections/evidence',{...appliedParams(),kind:facility.kind,facility_id:facility.id,offset,limit:50});if(version!==C.inspectorGeneration)return;C.evidenceFacility=facility;C.evidenceOffset=offset+data.items.length;
      const content=data.items.map(r=>`<div class="connection-evidence"><strong>문자 ${E(r.alert_id)} → ${E(r.facility_kind)}:${E(r.facility_id)}</strong><p>${E(r.recipient_name)} · ${E(r.recipient_code)} (${E(r.recipient_level)})</p><p>시설 법정동코드 ${E(r.facility_code)} · ${E(r.match)}</p><small>연결 키: ${E(r.key)}</small></div>`).join('');
      const previous=offset?el('conn-inspector').querySelector('.connection-evidence-rows')?.innerHTML||'':'';
      setInspector(`<h4>K1 · ${E(facility.name)}의 실제 연결 근거</h4><p>전체 근거 ${N(data.total)}개 · 문자·수신지역별 관계</p><div class="connection-evidence-rows">${previous}${content||'<p>현재 검색 조건의 연결 근거가 없습니다.</p>'}</div>${C.evidenceOffset<data.total?'<button type="button" class="connection-button secondary" data-inspect-more-evidence>근거 더 보기</button>':''}`);
    }catch(error){if(version===C.inspectorGeneration)setInspector(`<p>${E(error.message)}</p>`);}
  }

  async function sourceSearch(more=false) {
    const generation=C.searchGeneration=(C.searchGeneration||0)+1;
    if(!more){C.searchOffset=0;C.sourceRows=[];}const offset=C.searchOffset;
    try{const data=await apiGet('/api/connections/facility-search',{q:el('conn-source-query').value,kind:el('conn-source-kind').value,offset,limit:50});
      if(generation!==C.searchGeneration)return;
      C.sourceRows.push(...data.items);C.searchOffset=C.sourceRows.length;
      el('conn-source-results').innerHTML=C.sourceRows.map((r,i)=>`<button type="button" data-source-index="${i}">${E(r.name)}<br><small>${E(r.id)} · ${E(r.road_address||'')}</small></button>`).join('')+(C.searchOffset<data.total?'<button type="button" data-source-more>시설 더 찾기</button>':'')+(!data.total?'<p class="connection-help">검색 결과가 없습니다.</p>':'');
    }catch(error){status(error.message,true);}
  }

  function setupNearbyMap(){
    if(C.geoMap)return;
    C.geoMap=L.map('conn-k2-map',{preferCanvas:true,zoomControl:false}).setView(KOREA_CENTER,7);
    L.control.zoom({position:'topright'}).addTo(C.geoMap);C.geoMap.attributionControl.setPrefix(false);
    L.geoJSON(geometry,{interactive:false,style:{color:'#a8bdb2',weight:1,fillColor:'#edf4ef',fillOpacity:.5}}).addTo(C.geoMap);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxNativeZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(C.geoMap);
    C.mapLinks=L.layerGroup().addTo(C.geoMap);C.mapMarkers=L.layerGroup().addTo(C.geoMap);C.mapRadius=L.layerGroup().addTo(C.geoMap);C.mapSelected=L.layerGroup().addTo(C.geoMap);
    C.geoMap.on('moveend',drawNearbyMarkers);
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>C.geoMap.invalidateSize({pan:false,debounceMoveend:true})).observe(el('conn-k2-map'));
  }
  function renderNearbyMap(){
    setupNearbyMap();C.geoMap.invalidateSize({pan:false});C.mapSelected.clearLayers();
    const data=C.mapData,source=data.source;
    el('conn-map-status').textContent=`${source.name} 기준 · 반경 ${N(data.radius_m/1000)}km · 연결 시설 전체 ${N(data.total)}개 (목록 페이지와 관계없이 모두 표시)`;
    el('conn-map-selection').textContent='마커를 누르면 시설명·직선거리와 상세정보를 확인할 수 있어요. 숫자 묶음은 확대하거나 목록에서 모두 선택할 수 있습니다.';
    if(!data.source_has_coordinates){el('conn-map-status').textContent='기준 시설의 좌표가 없어 지도 연결을 표시할 수 없어요.';return;}
    C.mapCircle=L.circle([source.latitude,source.longitude],{radius:data.radius_m,color:'#b57433',weight:2,fillColor:'#e1bc7e',fillOpacity:.07}).addTo(C.mapRadius);
    L.marker([source.latitude,source.longitude],{icon:L.divIcon({className:'',html:`<span class="map-pin conn-source-pin">${icon(source.kind)}</span>`,iconSize:[36,36],iconAnchor:[18,18]}),alt:`기준 시설 ${source.name}`,title:`기준 시설 · ${source.name}`,zIndexOffset:1000}).addTo(C.mapRadius).bindTooltip(E('기준 시설 · '+source.name)).on('click',()=>{highlightMapFacility(source);showRecord(source.kind,source.id);});
    L.polyline(data.items.map(r=>[[source.latitude,source.longitude],[r.latitude,r.longitude]]),{color:'#639d87',weight:1,opacity:.35,interactive:false}).addTo(C.mapLinks);
    fitNearbyMap();drawNearbyMarkers();
  }
  function fitNearbyMap(){if(C.geoMap&&C.mapCircle){C.geoMap.invalidateSize({pan:false});C.geoMap.fitBounds(C.mapCircle.getBounds(),{padding:[25,25],maxZoom:14,animate:false});}}
  function drawNearbyMarkers(){
    if(!C.geoMap||!C.mapData?.source_has_coordinates)return;C.mapMarkers.clearLayers();
    const rows=C.mapData.items.map(r=>({...r,point:[r.latitude,r.longitude]}));
    for(const group of groupFacilityMarkers(rows,point=>C.geoMap.project(point,C.geoMap.getZoom()))){
      const center=group.reduce((p,r)=>[p[0]+r.latitude/group.length,p[1]+r.longitude/group.length],[0,0]);
      if(group.length===1){const r=group[0];L.marker(r.point,{icon:L.divIcon({className:'',html:`<span class="map-pin ${r.kind}">${icon(r.kind)}</span>`,iconSize:[31,31],iconAnchor:[15,15]}),alt:`${names[r.kind]} ${r.name}`,title:`${r.name} · 직선거리 ${N(r.distance_m)}m`}).addTo(C.mapMarkers).bindTooltip(E(`${r.name} · 직선거리 ${N(r.distance_m)}m`)).on('click',()=>{highlightMapFacility(r);showRecord(r.kind,r.id);});}
      else{L.marker(center,{icon:L.divIcon({className:'',html:`<span class="conn-map-cluster ${group[0].kind}">${N(group.length)}</span>`,iconSize:[38,38],iconAnchor:[19,19]}),alt:`주변 시설 ${group.length}개 묶음`,title:`주변 시설 ${group.length}개 묶음`}).addTo(C.mapMarkers).on('click',()=>{
        const content=document.createElement('div'),heading=document.createElement('strong'),expand=document.createElement('button'),list=document.createElement('div');heading.textContent=`연결 시설 ${N(group.length)}개`;expand.type='button';expand.textContent='확대해서 보기';expand.className='connection-button secondary';expand.addEventListener('click',()=>{C.geoMap.closePopup();C.geoMap.fitBounds(L.latLngBounds(group.map(r=>r.point)),{padding:[30,30],maxZoom:Math.min(19,C.geoMap.getZoom()+3),animate:false});});list.className='connection-map-cluster-list';
        for(const r of group){const b=document.createElement('button');b.type='button';b.textContent=`${r.name} · ${N(r.distance_m)}m`;b.addEventListener('click',()=>{C.geoMap.closePopup();highlightMapFacility(r);showRecord(r.kind,r.id);});list.append(b);}content.append(heading,expand,list);L.popup({maxWidth:340}).setLatLng(center).setContent(content).openOn(C.geoMap);
      });}
    }
    el('conn-k2-map').dataset.targetCount=String(rows.length);
  }
  function highlightMapFacility(row){
    if(!C.geoMap||!C.mapData?.source_has_coordinates)return;
    C.mapSelected.clearLayers();const source=C.mapData.source,pair=C.mapData.items.find(r=>r.id===row.id&&r.kind===row.kind);
    if(!pair){el('conn-map-selection').textContent=`기준 시설 · ${source.name}`;return;}
    const edge={rule:'K2',source,pair:{facility:pair,distance_m:pair.distance_m}};
    L.polyline([[source.latitude,source.longitude],[pair.latitude,pair.longitude]],{color:'#b57433',weight:3,opacity:1}).addTo(C.mapSelected).bindTooltip(E(`직선거리 ${N(pair.distance_m)}m · 눌러 연결 근거 확인`)).on('click',()=>inspectEdge(edge));
    L.circleMarker([pair.latitude,pair.longitude],{radius:13,color:'#b57433',weight:3,fill:false,interactive:false}).addTo(C.mapSelected);
    C.geoMap.panTo([pair.latitude,pair.longitude],{animate:false});el('conn-map-selection').textContent=`${source.name} → ${pair.name} · 직선거리 ${N(pair.distance_m)}m · 반경 ${N(C.params.radius_m/1000)}km 이내`;
  }

  async function openOriginal() {
    const data=C.inspected;if(!data)return;const r=data.record;
    if(data.kind==='alert'){
      for(const id of ['alert-from','alert-to','alert-type','alert-level'])el(id).value='';el('alert-scope').value='all';el('alert-sort').value='created_desc';
      el('alert-query').value=r.body||'';state.region='';state.alertLimit=PAGE_SIZE;state.archiveView='message';
      await setView('alerts',false);state.linkedAlert=apiAlert(r);state.selectedAlert=state.linkedAlert;apiLoadDetail('alert',state.selectedAlert);
    }else{
      el('query').value=r.name||'';el('include-inactive').checked=true;state.region='';state.nearby=false;state.kind=r.kind;state.facilityLimit=PAGE_SIZE;
      await setView('facilities',false);chooseFacility(apiFacility(r),true,true);
    }
  }

  function exportCsv() {const params=new URLSearchParams();Object.entries({...appliedParams(),mode:C.mode}).forEach(([k,v])=>{if(v!==undefined&&v!==null&&v!=='')params.set(k,String(v));});const a=document.createElement('a');a.href=window.SAFEON_CONFIG.apiBaseUrl.replace(/\/$/,'')+'/api/connections/export.csv?'+params;a.download=`SafeOn_${C.mode}_connections.csv`;a.click();}
  function exportSvg() {const clone=svg.cloneNode(true),bounds=diagramBounds();clone.setAttribute('viewBox',`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);clone.setAttribute('width',bounds.width);clone.setAttribute('height',bounds.height);clone.setAttribute('style','font-family:Malgun Gothic,Arial,sans-serif;background:white');const title=makeSvg('title',{},'SafeOn 현재 펼친 데이터 연결도');clone.prepend(title,makeSvg('rect',{...bounds,fill:'white'}));const blob=new Blob([new XMLSerializer().serializeToString(clone)],{type:'image/svg+xml;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`SafeOn_${C.mode}_${C.view}.svg`;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}

  el('conn-form').addEventListener('submit',e=>{e.preventDefault();run();});
  el('conn-type-options').addEventListener('click',e=>{const b=e.target.closest('[data-conn-type]');if(b)selectType(b.dataset.connType);});
  el('conn-alert-choice').addEventListener('change',()=>selectMessage(el('conn-alert-choice').value));
  el('conn-alert-choice-all').addEventListener('click',()=>selectMessage(''));
  el('conn-alert-choice-more').addEventListener('click',()=>loadAlertChoices(true).catch(error=>status(error.message,true)));
  el('conn-code-list').addEventListener('click',e=>{const b=e.target.closest('[data-explore-code]');if(b)explore(b.dataset.exploreCode);});
  el('conn-code-more').addEventListener('click',()=>{C.codeLimit+=48;renderCodes();buildModel();});
  el('conn-map-fit').addEventListener('click',fitNearbyMap);
  el('conn-mode').addEventListener('click',e=>{const b=e.target.closest('[data-conn-mode]');if(b)changeMode(b.dataset.connMode);});
  el('conn-view').addEventListener('click',e=>{const b=e.target.closest('[data-conn-view]');if(!b)return;C.view=b.dataset.connView;el('conn-view').querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));drawDiagram();fit();});
  ['conn-region','conn-type','conn-scope','conn-from','conn-to','conn-active','conn-radius'].forEach(id=>el(id).addEventListener('change',run));
  ['conn-query','conn-alert-id'].forEach(id=>el(id).addEventListener('input',()=>{clearTimeout(inputTimer);inputTimer=setTimeout(run,300);}));
  el('conn-reset').addEventListener('click',()=>{el('conn-form').reset();C.source=null;C.entity='alerts';el('conn-source-results').replaceChildren();el('conn-source-selection').textContent='기준 시설을 선택해 주세요.';changeMode('K1');});
  el('conn-fit').addEventListener('click',fit);el('conn-zoom-in').addEventListener('click',()=>zoom(.8));el('conn-zoom-out').addEventListener('click',()=>zoom(1.25));
  el('conn-more').addEventListener('click',moreRecords);el('conn-source-search').addEventListener('click',()=>sourceSearch(false));
  el('conn-source-query').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();sourceSearch(false);}});
  el('conn-source-kind').addEventListener('change',()=>{++C.searchGeneration;C.source=null;C.sourceRows=[];el('conn-source-results').replaceChildren();el('conn-source-selection').textContent='기준 시설을 선택해 주세요.';run();});
  el('conn-source-results').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-source-more')){sourceSearch(true);return;}C.source=C.sourceRows[Number(b.dataset.sourceIndex)];el('conn-source-selection').textContent=`${C.source.name} · ${C.source.id}`;run();});
  [el('conn-record-tabs'),el('conn-summary')].forEach(container=>container.addEventListener('click',e=>{const b=e.target.closest('[data-conn-entity]');if(!b)return;const entity=b.dataset.connEntity;if(entity==='regions'){C.detailGraph=false;C.drill=null;buildModel();return;}if(C.loaded[entity]){C.entity=entity;C.detailGraph=true;buildModel();renderRecords();}}));
  el('conn-records').addEventListener('click',e=>{const b=e.target.closest('[data-record-id]');if(b){if(C.mode==='K1'&&b.dataset.recordKind==='alert'){selectMessage(b.dataset.recordId);return;}if(C.mode==='K2')highlightMapFacility({kind:b.dataset.recordKind,id:b.dataset.recordId});showRecord(b.dataset.recordKind,b.dataset.recordId);}});
  el('conn-breadcrumb').addEventListener('click',e=>{
    if(e.target.closest('[data-conn-overview]'))explore(null);
    if(e.target.closest('[data-conn-map-region]')){state.region=C.drill;state.nearby=false;el('query').value='';state.kind='all';el('include-inactive').checked=!el('conn-active').checked;setView('facilities',true);}
    if(e.target.closest('[data-conn-alert-map]')){
      state.region=C.drill;state.linkedAlert=null;state.archiveView='map';state.alertLimit=PAGE_SIZE;
      for(const[target,source]of [['alert-query','q'],['alert-type','disaster_type'],['alert-from','start_date'],['alert-to','end_date']])el(target).value=C.params[source]||'';
      el('alert-level').value='';el('alert-scope').value=C.params.view||'all';setView('alerts',true);
    }
  });
  el('conn-inspector').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-inspect-original'))openOriginal();if(b.hasAttribute('data-inspect-region'))explore(b.dataset.inspectRegion);if(b.hasAttribute('data-inspect-one-alert')){el('conn-alert-id').value=C.inspected.record.id;changeMode('K1');}if(b.hasAttribute('data-inspect-nearby')){C.source=C.inspected.record;el('conn-source-kind').value=C.source.kind;el('conn-source-selection').textContent=`${C.source.name} · ${C.source.id}`;changeMode('K2');}if(b.hasAttribute('data-inspect-evidence'))showEvidence(C.inspected.record);if(b.hasAttribute('data-inspect-more-evidence'))showEvidence(C.evidenceFacility,C.evidenceOffset);});
  el('conn-csv').addEventListener('click',exportCsv);el('conn-svg').addEventListener('click',exportSvg);
})();
