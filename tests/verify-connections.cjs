// Live integration verification against the supplied prototype's independent core.
// Start the API first. Optional argument: path to the supplied source/core.js.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const reference=process.argv[2]||path.join(__dirname,'reference','safeon-core.js');
vm.runInThisContext(fs.readFileSync(reference,'utf8'));
const C=globalThis.SafeOnCore,base=process.env.SAFEON_TEST_API||'http://127.0.0.1:8001';
const val=v=>v&&typeof v==='object'&&!Array.isArray(v)?v['@value']??v['@list']??v['@id']:v;
const list=v=>Array.isArray(val(v))?val(v).map(x=>String(val(x))):[];
const digest=content=>crypto.createHash('sha256').update(content).digest('hex');
async function get(url,params={}){const u=new URL(base+url);for(const[k,v]of Object.entries(params))if(v!==null&&v!==undefined&&v!=='')u.searchParams.set(k,String(v));const r=await fetch(u,{headers:{Connection:'close'}});assert.ok(r.ok,`${r.status} ${await (!r.ok?r.text():Promise.resolve(''))}`);return r.json();}
function csvParse(text){const rows=[];let row=[],cell='',quoted=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(c===','&&!quoted){row.push(cell);cell='';}else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(Boolean))rows.push(row);row=[];cell='';}else cell+=c;}if(cell||row.length){row.push(cell);rows.push(row);}return rows;}
async function run(){
 const meta=await get('/api/connections/metadata'),data={h:[],s:[],a:[],provinceNames:{}},sourceFiles=[];
 for(const source of meta.sources){let file=path.join(root,'data',source.name);if(!fs.existsSync(file))file=path.resolve(root,'..',source.name);const content=fs.readFileSync(file),doc=JSON.parse(content.toString('utf8').replace(/^\uFEFF/,''));assert.equal(digest(content),source.sha256);sourceFiles.push({file,sha256:source.sha256,records:doc['@graph'].length});
  for(const r of doc['@graph']){if(source.kind==='alerts')data.a.push({id:String(val(r['dc:identifier'])),text:val(r['schema:text'])||'',time:val(r['schema:dateCreated'])||'',regions:list(r['koso:recipientRegionName']),regionIds:list(r['koso:recipientRegionId']),codes:list(r['koso:legalDongCode']),type:val(r['koso:disasterTypeName']),typeId:String(val(r['koso:disasterTypeId'])),usable:val(r['koso:isUsableForMap'])===true});
   else{const kind=source.kind==='hospitals'?'h':'s';data[kind].push({kind,id:String(val(r['dcterms:identifier'])),name:val(r['schema:name']),address:val(r['schema:address']),lat:Number(val(r['schema:latitude'])),lon:Number(val(r['schema:longitude'])),code:String(val(r['koso:legalDongCode'])),status:val(r['koso:operatingStatus'])});}}
 }
 const api=C.create(data),report={reference_core:reference,reference_sha256:digest(fs.readFileSync(reference)),sources:sourceFiles,cases:[]};
 assert.deepEqual({hospitals:data.h.length,shelters:data.s.length,alerts:data.a.length,usable:data.a.filter(r=>r.usable).length},{hospitals:529,shelters:18814,alerts:60081,usable:42716});
 const cases=[{}, {view:'map'}, {alert_id:'205211'}, {alert_id:'205211',active_only:false}, {alert_id:'205213'},
  {region_code:'4311000000'}, {region_code:'4300000000',view:'map'},
  {region_code:'4311000000',view:'map',disaster_type:'3',start_date:'2024-07-01',end_date:'2024-07-31'},
  {q:'__safeon_no_result_1199__'}, {start_date:'2030-01-01',end_date:'2030-12-31'}];
 const key=f=>(f.kind==='h'?'hospital':'shelter')+':'+f.id;
 for(const [caseIndex,p]of cases.entries()){
  const rows=data.a.filter(a=>(p.view!=='map'||a.usable)&&(!p.alert_id||a.id===p.alert_id)&&(!p.region_code||a.codes.some(c=>C.codeMatches(p.region_code,c)))&&(!p.disaster_type||a.typeId===p.disaster_type)&&(!p.start_date||a.time.slice(0,10)>=p.start_date)&&(!p.end_date||a.time.slice(0,10)<=p.end_date)&&(!p.q||C.norm(a.text).includes(C.norm(p.q))));
  const facilities=api.matchFacilities(rows.flatMap(a=>a.codes),p.active_only!==false),expectedH=facilities.filter(f=>f.kind==='h'),expectedS=facilities.filter(f=>f.kind==='s');
  const actual=await get('/api/connections',p);assert.equal(actual.summary.alerts,rows.length);assert.equal(actual.summary.hospitals,expectedH.length);assert.equal(actual.summary.shelters,expectedS.length);
  assert.deepEqual(new Set(actual.recipient_regions.map(r=>r.code)),new Set(rows.flatMap(a=>a.codes)));
  const codeCounts=new Map();for(const a of rows)for(const code of new Set(a.codes))codeCounts.set(code,(codeCounts.get(code)||0)+1);
  for(const region of actual.recipient_regions){assert.equal(region.alerts,codeCounts.get(region.code));const connected=api.matchFacilities([region.code],p.active_only!==false);assert.equal(region.hospitals,connected.filter(f=>f.kind==='h').length);assert.equal(region.shelters,connected.filter(f=>f.kind==='s').length);assert.equal(region.prefix,C.scope(region.code).prefix);}
  const provinceIDs=new Map();for(const a of rows)for(const code of new Set(a.codes.map(c=>c.slice(0,2)+'00000000'))){if(!provinceIDs.has(code))provinceIDs.set(code,new Set());provinceIDs.get(code).add(a.id);}
  for(const region of actual.regions){assert.equal(region.alerts,provinceIDs.get(region.code).size);assert.equal(region.hospitals,expectedH.filter(f=>f.code.startsWith(region.code.slice(0,2))).length);assert.equal(region.shelters,expectedS.filter(f=>f.code.startsWith(region.code.slice(0,2))).length);}
  for(const entity of ['hospitals','shelters']){const expected=entity==='hospitals'?expectedH:expectedS,seen=[];if(caseIndex===0||expected.length<=200){for(let offset=0;offset<expected.length||offset===0;offset+=200){const page=await get('/api/connections/records',{...p,entity,limit:200,offset});assert.equal(page.total,expected.length);seen.push(...page.items.map(f=>f.kind+':'+f.id));if(!page.items.length)break;}assert.deepEqual(new Set(seen),new Set(expected.map(key)));}
   else{const first=await get('/api/connections/records',{...p,entity,limit:1}),last=await get('/api/connections/records',{...p,entity,limit:1,offset:Math.max(0,expected.length-1)});assert.equal(first.total,expected.length);assert.equal(last.items.length,expected.length?1:0);}}
  const lastAlert=await get('/api/connections/records',{...p,entity:'alerts',limit:1,offset:Math.max(0,rows.length-1)});assert.equal(lastAlert.total,rows.length);assert.equal(lastAlert.items.length,rows.length?1:0);
  const monthTotal=actual.monthly.reduce((n,m)=>n+(m.count||0),0);assert.equal(monthTotal,rows.length);
  report.cases.push({params:p,alerts:rows.length,hospitals:expectedH.length,shelters:expectedS.length,province_buckets_match:true,paging_verified:true});
 }
 const regionCodes=[...new Set(data.a.flatMap(a=>a.codes))],expectedRegionEdges=new Set();
 for(const code of regionCodes)for(const f of api.matchFacilities([code],true))expectedRegionEdges.add(code+'|'+key(f));
 const csvResponse=await fetch(base+'/api/connections/export.csv',{headers:{Connection:'close'}});assert.ok(csvResponse.ok);const csvRows=csvParse((await csvResponse.text()).replace(/^\uFEFF/,''));const header=csvRows.shift(),records=csvRows.map(row=>Object.fromEntries(header.map((h,i)=>[h,row[i]])));
 const alertIDs=new Set(records.filter(r=>r.relation==='K1_ALERT_REGION'||r.relation==='ALERT_UNLINKED').map(r=>r.source_id));
 const regionEdges=new Set(records.filter(r=>r.relation==='K1_REGION_FACILITY').map(r=>r.recipient_code+'|'+r.target_kind+':'+r.target_id));
 assert.deepEqual(alertIDs,new Set(data.a.map(a=>a.id)));assert.deepEqual(regionEdges,expectedRegionEdges);
 report.full_csv={relation_rows:records.length,unique_alerts:alertIDs.size,region_facility_edges:regionEdges.size,all_reference_edges_match:true};
 report.nearby=[];
 for(const[kind,id,radius]of [['hospital','A2600008',500],['shelter','5790000-S200200175',3000]]){const source=api.facilityByKey.get((kind==='hospital'?'h':'s')+':'+id),expected=api.nearby(source,radius,true).within,actual=await get('/api/connections/nearby',{kind,facility_id:id,radius_m:radius,limit:200});assert.deepEqual(new Set(actual.items.map(r=>r.facility.kind+':'+r.facility.id)),new Set(expected.map(r=>key(r.facility))));for(const pair of actual.items){const referenceDistance=expected.find(r=>key(r.facility)===pair.facility.kind+':'+pair.facility.id).distance;assert.ok(Math.abs(pair.distance_m-referenceDistance)<=Math.max(1,referenceDistance)*.007);}assert.ok(actual.items.every((r,i)=>i===0||actual.items[i-1].distance_m<=r.distance_m));report.nearby.push({kind,id,radius,matched:actual.total,distance_sorted:true});}
 let cross;for(const h of data.h){const candidate=api.nearby(h,480,true).within.find(r=>r.facility.code.slice(0,5)!==h.code.slice(0,5));if(candidate){cross={source:h,target:candidate.facility};break;}}
 assert.ok(cross);const crossData=await get('/api/connections/nearby',{kind:'hospital',facility_id:cross.source.id,radius_m:500,limit:200});assert.ok(crossData.items.some(r=>r.facility.id===cross.target.id));report.cross_district={hospital:cross.source.id,hospital_code:cross.source.code,shelter:cross.target.id,shelter_code:cross.target.code,included:true};
 report.map_radii=[];
 for(const radius of [10000,20000,30000]){const p={kind:'hospital',facility_id:'A2600008',radius_m:radius},mapped=await get('/api/connections/nearby/map',p),ids=[];for(let offset=0;offset<mapped.total;offset+=200){const page=await get('/api/connections/nearby',{...p,offset,limit:200});assert.equal(page.total,mapped.total);ids.push(...page.items.map(r=>r.facility.id));}assert.equal(mapped.items.length,mapped.total);assert.deepEqual(new Set(mapped.items.map(r=>r.id)),new Set(ids));assert.ok(mapped.items.every(r=>r.distance_m<=radius));report.map_radii.push({radius_km:radius/1000,total:mapped.total,all_targets_match_paged_results:true});}
 const types=await get('/api/alerts/metadata');assert.deepEqual(new Set(types.disaster_types.map(t=>t.code)),new Set(data.a.map(a=>a.typeId)));report.selectable_disaster_types=types.disaster_types.length;
 const evidence=await get('/api/connections/evidence',{alert_id:'205211',kind:'hospital',facility_id:'A2600008'});assert.ok(evidence.items.some(r=>r.alert_id==='205211'&&r.recipient_code==='1215000000'&&r.facility_code==='1215013300'));report.suncheon_evidence_verified=true;
 for(const source of sourceFiles)assert.equal(digest(fs.readFileSync(source.file)),source.sha256);
 report.source_files_unchanged=true;report.passed=true;
 const destination=path.join(root,'reports','connections','verification.json');fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(report,null,2));console.log(JSON.stringify({report:destination,passed:true,cases:report.cases,full_csv:report.full_csv,nearby:report.nearby,cross_district:report.cross_district},null,2));
}
run().catch(error=>{console.error(error);process.exitCode=1;});
