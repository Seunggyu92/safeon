(function(root){
'use strict';
const norm=s=>String(s??'').normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
const addressKey=s=>String(s??'').normalize('NFKC').replace(/\s+/gu,'');
const number=n=>Number.isFinite(n);
function scope(code){
 const c=String(code??'');
 if(!/^\d{10}$/.test(c)||c==='0000000000')return null;
 if(c.endsWith('00000000'))return{code:c,prefix:c.slice(0,2),level:'시·도'};
 if(c.endsWith('000000'))return{code:c,prefix:c.slice(0,4),level:'시·군(하위 구 포함)'};
 if(c.endsWith('00000'))return{code:c,prefix:c.slice(0,5),level:'시·군·구'};
 if(c.endsWith('00'))return{code:c,prefix:c.slice(0,8),level:'읍·면·동'};
 return{code:c,prefix:c,level:'리'};
}
function codeMatches(region,facility){const s=scope(region);return Boolean(s&&/^\d{10}$/.test(String(facility))&&String(facility).startsWith(s.prefix));}
function geoValid(f){return Boolean(f&&number(f.lat)&&number(f.lon)&&Math.abs(f.lat)<=90&&Math.abs(f.lon)<=180);}
function distance(a,b){
 if(!geoValid(a)||!geoValid(b))return Infinity;
 const rad=Math.PI/180,p1=a.lat*rad,p2=b.lat*rad,dp=(b.lat-a.lat)*rad,dl=(b.lon-a.lon)*rad;
 const h=Math.sin(dp/2)**2+Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;
 return 6371008.8*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
}
function create(data){
 const facilities=data.h.concat(data.s),facilityByKey=new Map(facilities.map(f=>[f.kind+':'+f.id,f]));
 const alertsById=new Map(data.a.map(a=>[a.id,a]));
 const prefixes=new Map(),addresses=new Map();
 for(const f of facilities){
  if(/^\d{10}$/.test(f.code))for(const n of [2,4,5,8,10]){const p=f.code.slice(0,n);if(!prefixes.has(p))prefixes.set(p,[]);prefixes.get(p).push(f);}
  if(f.addressKey){if(!addresses.has(f.addressKey))addresses.set(f.addressKey,[]);addresses.get(f.addressKey).push(f);}
 }
 const search=data.a.map(a=>norm(a.id+' '+a.text+' '+a.regions.join(' ')+' '+a.codes.join(' ')));
 function matchFacilities(codes,active=true){
  const found=new Map();
  for(const c of new Set(codes)){const s=scope(c);if(s)for(const f of prefixes.get(s.prefix)||[]){if(active&&f.kind==='s'&&f.status!=='사용중')continue;found.set(f.kind+':'+f.id,f);}}
  return Array.from(found.values());
 }
 function filterAlerts(f={}){
  const q=norm(f.query||'');
  if(f.start&&f.end&&f.start>f.end)return[];
  return data.a.filter((a,i)=>(f.mode==='all'||a.usable)&&(!f.type||a.type===f.type)&&(!f.start||a.time.slice(0,10)>=f.start)&&(!f.end||a.time.slice(0,10)<=f.end)&&(!q||search[i].includes(q)));
 }
 function nearby(source,radius=500,active=true){
  if(!geoValid(source))return{within:[],nearest:null};
  let nearest=null;const within=[];
  for(const f of source.kind==='s'?data.h:data.s){
   if(active&&f.kind==='s'&&f.status!=='사용중')continue;
   const m=distance(source,f);if(!number(m))continue;
   const r={facility:f,distance:m};
   if(!nearest||m<nearest.distance)nearest=r;
   if(m<=radius)within.push(r);
  }
  within.sort((a,b)=>a.distance-b.distance);return{within,nearest};
 }
 function sameAddress(source,active=true){
  if(!source?.addressKey)return[];
  return(addresses.get(source.addressKey)||[]).filter(f=>f.kind!==source.kind&&(!active||f.kind!=='s'||f.status==='사용중'));
 }
 function addressPairs(active=true){
  const result=[];
  for(const h of data.h)for(const s of sameAddress(h,active))result.push({hospital:h,shelter:s});
  return result;
 }
 function monthly(alerts){
  if(!alerts.length)return[];const counts=new Map();
  for(const a of alerts){const k=a.time.slice(0,7);counts.set(k,(counts.get(k)||0)+1);}
  const keys=[...counts.keys()].sort(),start=keys[0].split('-').map(Number),end=keys.at(-1);
  const result=[];let[y,m]=start;
  while(`${y}-${String(m).padStart(2,'0')}`<=end){const k=`${y}-${String(m).padStart(2,'0')}`;result.push({key:k,count:counts.get(k)||0});if(++m>12){y++;m=1;}}
  return result;
 }
 function provinces(alerts,metric='alerts',active=true){
  const counts=new Map();
  if(metric==='alerts')for(const a of alerts){for(const p of new Set(a.codes.filter(c=>scope(c)).map(c=>c.slice(0,2))))counts.set(p,(counts.get(p)||0)+1);}
  else for(const f of metric==='hospitals'?data.h:data.s){if(active&&f.kind==='s'&&f.status!=='사용중')continue;const p=f.code.slice(0,2);counts.set(p,(counts.get(p)||0)+1);}
  return[...counts].map(([code,count])=>({code,name:data.provinceNames[code]||`지역코드 ${code}`,count})).sort((a,b)=>b.count-a.count||a.code.localeCompare(b.code));
 }
 function sourceNode(f){
  if(f.kind==='a'||f.text!==undefined){
   return{'@id':f.uri,'dc:identifier':f.id,'schema:text':f.text,'schema:dateCreated':f.time,'koso:recipientRegionName':f.regions,'koso:recipientRegionId':f.regionIds,'koso:disasterTypeName':f.type,'koso:disasterTypeId':f.typeId,'koso:emergencyLevelName':f.level,'koso:emergencyLevelId':f.levelId,'koso:isUsableForMap':f.usable,'koso:legalDongCode':f.codes};
  }
  const n={'@id':f.uri,'dcterms:identifier':f.id,'schema:name':f.name,'koso:normalizedName':f.norm,'schema:address':f.address,'schema:latitude':f.kind==='s'?{'@value':f.latRaw,'@type':'xsd:decimal'}:f.latRaw,'schema:longitude':f.kind==='s'?{'@value':f.lonRaw,'@type':'xsd:decimal'}:f.lonRaw,'koso:legalDongCode':f.code};
  if(f.kind==='h')n['schema:telephone']=f.phone;
  else{n['schema:maximumAttendeeCapacity']={'@value':f.capacityRaw??String(f.capacity),'@type':'xsd:int'};n['koso:operatingStatus']=f.status;n['koso:locationType']=f.locationType;n['dbo:area']={'@value':f.areaRaw??String(f.area),'@type':'xsd:double'};n['koso:designatedDate']={'@value':f.designated,'@type':'xsd:date'};if(f.end)n['koso:designationEndDate']={'@value':f.end,'@type':'xsd:date'};}
  return n;
 }
 return{data,facilities,facilityByKey,alertsById,matchFacilities,filterAlerts,nearby,sameAddress,addressPairs,monthly,provinces,sourceNode};
}
root.SafeOnCore={norm,addressKey,scope,codeMatches,geoValid,distance,create};
})(typeof globalThis!=='undefined'?globalThis:this);
