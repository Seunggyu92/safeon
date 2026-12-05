const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../assets/connections.js'),'utf8');
const code=source.slice(source.indexOf('  function node('),source.indexOf('  function makeSvg('));
function model(detailGraph=true){
  const alert={id:'1',created_at:'2024-07-01T10:00:00',disaster_type:{name:'호우'}};
  const facility=(kind,id,region_code)=>({kind,id,region_code,name:kind+' '+id});
  const C={mode:'K1',view:'graph',detailGraph,codeLimit:12,drill:null,
    loaded:{alerts:{items:[alert],total:1},hospitals:{items:[facility('hospital','SAME','1111010100'),facility('hospital','H2','1120010100')]},shelters:{items:[facility('shelter','SAME','1111010100')]}},
    summary:{selected_alert:alert,summary:{alerts:1,hospitals:2,shelters:1,recipient_codes:3},recipient_regions:[
      {code:'1111000000',prefix:'1111',name:'종로구',hospitals:1,shelters:1},
      {code:'1111010100',prefix:'11110101',name:'청운동',hospitals:1,shelters:1},
      {code:'1120000000',prefix:'1120',name:'성동구',hospitals:1,shelters:0}]}};
  const fields=new Map(),context=vm.createContext({C,N:String,E:String,selectedTypeName:()=> '호우',regionName:String,drawDiagram(){},fit(){},el:id=>{if(!fields.has(id))fields.set(id,{});return fields.get(id);}});
  vm.runInContext(code+'\nbuildModel();',context);return C;
}
test('one message has a separate node for every actual recipient code',()=>{
  const C=model();
  assert.deepEqual(Array.from(C.nodes.filter(n=>n.kind==='region'),n=>n.id).sort(),['code:1111000000','code:1111010100','code:1120000000']);
  assert.equal(C.nodes.some(n=>n.id==='range'),false);
  assert.equal(C.edges.filter(e=>e.from==='alert:1').length,3);
});
test('overlapping recipient ranges share facility nodes and only draw valid containment edges',()=>{
  const C=model(),facilities=C.nodes.filter(n=>['hospital','shelter'].includes(n.kind));
  assert.equal(facilities.length,3);assert.equal(new Set(facilities.map(n=>n.id)).size,3);
  const edges=C.edges.filter(e=>e.facility);assert.equal(edges.length,5);
  for(const edge of edges){assert.equal(edge.from,'code:'+edge.recipient.code);assert.ok(edge.facility.region_code.startsWith(edge.recipient.prefix));assert.equal(edge.to,edge.facility.kind+':'+edge.facility.id);}
  assert.equal(C.edges.some(e=>e.from==='code:1120000000'&&e.to==='shelter:SAME'),false);
});
test('collapsed facility groups retain the count and scope of each individual code',()=>{
  const C=model(false);
  const groups=C.nodes.filter(n=>n.group?.entity);
  assert.equal(groups.length,6);
  for(const group of groups){const region=C.summary.recipient_regions.find(r=>r.code===group.group.code);assert.ok(region);assert.ok(group.label.includes(String(region[group.group.entity])));}
  assert.equal(C.edges.some(e=>e.from==='code:1120000000'&&e.to.endsWith(':shelter')),false);
});
