const sha='2338e1ec217855153b44f83a34262bece46ebc03', repo='RSDWArchive/RSDWArchive', url='https://raw.githubusercontent.com/'+repo+'/'+sha+'/1.1.0.1/json/RSDragonwilds/';
const tree=async(path,rec='')=>{const r=await fetch("https://api.github.com/repos/"+repo+"/git/trees/"+path+rec); if(!r.ok)throw Error(await r.text());const data=await r.json();if(data.truncated)throw Error(path);return data.tree};
const getAssets=async()=> {
 const base=sha+':1.1.0.1/json/RSDragonwilds/';
 const paths=await Promise.all(['Content/UI/JournalData','Content/Gameplay/BaseBuilding','Content/Gameplay/BaseBuilding_New','Plugins'].map(async prefix=>{
 const files=await tree(base+prefix,'?recursive=1');
 return files.filter(x=>x.type==='blob'&&x.path.endsWith('.json')).map(x=>prefix+'/'+x.path);
 }));
 return paths.flat()
};

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const cache=path.join(os.tmpdir(),'sync-catalog-'+sha+'.json');
const assets=fs.existsSync(cache)? JSON.parse(fs.readFileSync(cache)): {};
const candidates=(await getAssets()).filter(p=>
  /\/(JOURNAL_|PD_|BUILDPIECE_|DA_BaseBuilding_|DA_BuildPiece_|DA_T[1-5]_|DA_FarmPlot_)/i.test(p) &&
  !/DerivedData|deleted|deprecated|\/test[s_\/]|\/debug|\/prototype/i.test(p));
const pending=candidates.filter(p=>!(p in assets));
console.log('Archive records to check',pending.length);
let failures=0;
async function next(){
  while(pending.length&&failures<6){
    const file=pending.shift();
    for(let attempt=1;attempt<=5;attempt++){
      try {
        const r=await fetch(url+file.split('/').map(encodeURIComponent).join('/'), {signal:AbortSignal.timeout(20000)});
        if(!r.ok) throw Error(r.status+' '+file);
        const data=await r.json();
        assets[file]=data.filter(row=>row.Properties?.PersistenceID).map(({Type,Name,Properties:p})=>({
          type:Type, id:p.PersistenceID, name:p.DisplayName?.SourceString || p.DisplayName?.LocalizedString, code:Name
        }));
        if(pending.length%150===0)fs.writeFileSync(cache,JSON.stringify(assets));
        break;
      } catch(e) {
        if(attempt===5) {failures++;console.error(String(e));}
        else await new Promise(resolve=>setTimeout(resolve,750*attempt*attempt));
      }
    }
  }
}
await Promise.all(Array.from({length:6},next));
fs.writeFileSync(cache,JSON.stringify(assets));
if(failures)throw Error('Some Archive files failed. Run again to retry.');
const records=candidates.flatMap(p=>assets[p].map(row=>({...row,path:p})));
// Store short picker labels and IDs only. No art, story text or player saves.
const root=new URL('../src-tauri/',import.meta.url);
const read=file=>JSON.parse(fs.readFileSync(new URL(file,root)));
const registry=read('vanilla-ids.json');
const native=read('native-file-ids.json');
const nativeIds=new Set(native.ids);
const prayers=JSON.parse(fs.readFileSync(process.argv[2]||path.join(os.tmpdir(),'sync-prayer-catalog.json')));
if(registry.version!=='1.1.0.1'||prayers.fingerprint!==native.fingerprint||native.fail)throw Error('Check source versions');
async function tool(file){
  const r=await fetch('https://raw.githubusercontent.com/'+registry.source+'/'+registry.revision+'/website/tools/'+file+'.json');
  if(!r.ok)throw Error(file+' '+r.status);
  return r.json();
}
const [items,recipes,quests,spells]=await Promise.all(['item-editor/data/catalog','recipe-unlocker/data/recipes','quest-editor/data/quests','spell-editor/data/spells'].map(tool));
if(quests.version!==registry.version)throw Error('Unexpected Tools version');
const toolsTree=await fetch('https://api.github.com/repos/'+registry.source+'/git/trees/'+registry.revision+'?recursive=1').then(r=>r.json());
if(toolsTree.truncated)throw Error('Incomplete Archive icon index');
const icons=Object.fromEntries(toolsTree.tree.filter(f=>/^website\/shared\/icons\/[A-Za-z0-9_.-]+\.png$/.test(f.path))
  .map(f=>[path.basename(f.path),{size:f.size,blob:f.sha}]));
const groups={Item:[],Recipe:[],Quest:[],Spell:[],Journal:[],Building:[],Prayer:[]};
const words=s=>s.replace(/^(JOURNAL|BUILDPIECE|DA|PD|ITEM|RECIPE|spell)_/i,'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_/]+/g,' ').trim();
function add(kind,id,name,group,code,stack,image){
  if(!/^[a-zA-Z0-9_-]{22}$/.test(id))throw Error('Bad '+kind+' identifier '+id);
  if(!name||name==='None'||name.includes('<MISSING'))name=words(code);
  groups[kind].push({id,name:name.trim(),group,code,stack,icon:icons[image]?image:undefined});
}
for(const tab of Object.values(items.tabs)){
  for(const i of tab.items)add('Item',i.itemData,i.name,i.category?.split('/')[0]||tab.label,path.basename(i.sourcePath||'','.json'),i.maxStack,path.basename(i.iconPath||""));
}
for(const r of recipes){
  const station=words(r.row_name||'').replace(/^Craft /,'').replace(/ Recipe.*$/,'');
  add('Recipe',r.persistence_id,r.display_name,station||words(r.name).split(' ')[0],r.name,undefined,r.icon);
}
for(const q of quests.quests)add('Quest',q.persistence_id,q.display_name,(q.is_main_quest?'Main':'Side')+' · '+words(q.quest_region||'Other'),q.internal_name);
for(const s of spells)add('Spell',s.persistence_id,s.display_name,s.requirements||'No requirement',s.internal_name,undefined,s.spell_icon);
const journalTypes={JournalEntryKnowLoreData:'Lore',JournalEntryKnowTreasureData:'Treasure maps',JournalEntryKnowPeopleData:'People',JournalEntryKnowPlaceData:'Places',JournalEntryRecipeData:'Recipe pages',JournalEntryWorldData:'World'};
for(const r of records){
  if(!nativeIds.has(r.id))continue;
  if(journalTypes[r.type])add('Journal',r.id,r.name,journalTypes[r.type],r.code);
  if(r.type==='BuildingPieceData'){
    const tier=r.code.match(/^DA_T(\d+)_/);
    add('Building',r.id,r.name,tier?'Tier '+tier[1]:r.code.startsWith('DA_BaseBuilding')?'Decorations':words(r.path.split('/').at(-2)),r.code);
  }
}
for(const [code,id] of Object.entries(prayers.prayers)){
  if(!nativeIds.has(id)||!candidates.some(p=>p.endsWith('/'+code+'.json')))throw Error('Unknown prayer '+code);
  add('Prayer',id,words(code),'Prayer',code);
}
const pictures=new Map();
for(const row of [...groups.Item,...groups.Recipe])if(row.icon){
  const old=pictures.get(row.name);
  pictures.set(row.name,old===undefined||old===row.icon?row.icon:null);
}
for(const row of groups.Journal)if(row.group==='Recipe pages')row.icon=pictures.get(row.name)||undefined;
for(const [kind,entries] of Object.entries(groups)){
  const ids=[...new Set(entries.map(e=>e.id))].sort();
  if(entries.length!==ids.length||!entries.length||entries.some(e=>!e.name))throw Error('Invalid '+kind+' labels or duplicate IDs');
  if(registry.ids[kind]&&JSON.stringify(ids)!==JSON.stringify(registry.ids[kind]))throw Error('Refresh vanilla IDs for '+kind);
  entries.sort((a,b)=>a.name.localeCompare(b.name,'en')||a.id.localeCompare(b.id,'en'));
  console.log(kind,entries.length,entries.filter(e=>e.icon).length,'icons');
}
const images=Object.fromEntries([...new Set(Object.values(groups).flat().map(e=>e.icon).filter(Boolean))].sort().map(i=>[i,icons[i]]));
if(Object.keys(images).length<800)throw Error('Incomplete icon pack');
fs.writeFileSync(new URL('record-icons.json',root),JSON.stringify({revision:registry.revision,images})+'\n');
console.log('Icon pack',Object.keys(images).length,Object.values(images).reduce((n,i)=>n+i.size,0));
const catalog={version:registry.version,archive:sha,tools:registry.revision,game:native.fingerprint,groups};
fs.writeFileSync(new URL("character-records.json",root),JSON.stringify(catalog)+'\n');
