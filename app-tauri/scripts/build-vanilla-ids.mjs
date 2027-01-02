import fs from "node:fs";
const ROOT=new URL("../src-tauri/",import.meta.url);
const sha="4169adce3d344f66c9c9c56692f20c31f00d9431";
const get=async path=>{let r=await fetch("https://raw.githubusercontent.com/RSDWArchive/RSDWTools/"+sha+"/"+path);if(!r.ok)throw Error(r.status+" "+path);return await r.json()};
(async()=>{let [items,recipes,quests,spells,appearance]=await Promise.all(["item-editor/data/catalog","recipe-unlocker/data/recipes","quest-editor/data/quests","spell-editor/data/spells","character-editor/data/character_catalog"].map(p=>get("website/tools/"+p+".json")));
const tree=await fetch("https://api.github.com/repos/RSDWArchive/RSDWTools/git/trees/"+sha+"?recursive=1").then(r=>r.json());
const skills=[];
for(const file of tree.tree.filter(f=>/^data\/skills\/.+\.json$/.test(f.path))){
  const data=await get(file.path);
  const id=JSON.stringify(data).match(/"PersistenceID":"([^"]+)"/)?.[1];
  if(id)skills.push(id);
}
const unique=values=>[...new Set(values.filter(x=>typeof x==="string"&&x.trim()))].sort();
const ids={
  Item:unique(Object.values(items.tabs).flatMap(t=>t.items||[]).map(i=>i.itemData)),
  Recipe:unique(recipes.map(r=>r.persistence_id)),
  Quest:unique(quests.quests.map(q=>q.persistence_id)),
  Spell:unique(spells.map(s=>s.persistence_id)),Skill:unique(skills),
};
if(ids.Item.length<1200||ids.Recipe.length<900||ids.Quest.length<40||ids.Skill.length<10||ids.Spell.length<20)throw Error("Missing native IDs");
const rows=Object.fromEntries(Object.entries(appearance).filter(([k,v])=>Array.isArray(v)&&v.every(s=>typeof s==="string")));
const registry={version:quests.version,source:"RSDWArchive/RSDWTools",revision:sha,ids,appearance:rows};
console.log(quests.version,Object.entries(ids).map(([k,v])=>[k,v.length]),Object.keys(rows));
fs.writeFileSync(new URL("vanilla-ids.json",ROOT),JSON.stringify(registry,null,2)+"\n");
})();