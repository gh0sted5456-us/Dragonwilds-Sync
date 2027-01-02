import {test} from "node:test";
import assert from "node:assert/strict";
import {matchCandidates,serverCandidates} from "../src/lib/modUpdates.ts";
test("server folders are isolated by loader and match inherited or renamed copies",()=>{
  const rows=[
    {lane:"UE4SS",path:"D:/A/Mods/Old",identity:{modId:"kit"}},
    {lane:"RuneSchema",path:"D:/A/Mods/RuneSchema/mods/Kit.json"},
    {lane:"UE4SS",path:"D:/A/Mods/Other",linked:true},
    {lane:"UE4SS",path:"D:/A/Mods/Owned",linked:true,managedLink:true},
  ];
  const ue=serverCandidates(rows,"ue4ss_mod");
  assert.deepEqual(ue.map(m=>m.folder),["Old","Other","Owned"]);
  assert.equal(ue[1].linked,true);
  assert.equal(ue[2].linked,false);
  assert.equal(matchCandidates({...zip,identity:{modId:"Kit"}},ue)[0].id,rows[0].path);
  const rs=serverCandidates(rows,"runeschema_mod");
  const report={...zip,suggestedLane:"runeschema_mod",detectedFilesPreview:["Kit.json"]};
  assert.equal(matchCandidates(report,rs)[0].exact,true);
  assert.equal(matchCandidates(report,rs,"no-such-path")[0].id,rows[1].path);
});
const zip={suggestedLane:"ue4ss_mod",suggestedFolderName:"WeaponHolster",detectedFilesPreview:["dlls/main.dll","paks/WeaponHolster_P.pak"]};
const row={id:"one",folder:"Weaponholster",name:"Weapon Holster"};
test("folder match without provider or ID, ambiguous copies and no stale target",()=>{
  assert.equal(matchCandidates(zip,[row])[0].exact,true);
  assert.equal(matchCandidates(zip,[row,{...row,id:"two"}]).length,2);
  assert.deepEqual(matchCandidates(zip,[],"one"),[]);
});
test("renamed folders with matching IDs, conflicting projects and protected copies",()=>{
  const identity={modId:"weapon.holster"};
  const report={...zip,identity,downloadSource:{project:17,file:123}};
  assert.equal(matchCandidates(report,[{...row,folder:"Old",identity}])[0].exact,true);
  for(const other of [{project:18},{identity:{modId:"different"}},{linked:true},{protected:true}])
    assert(matchCandidates(report,[{...row,...other}])[0].blocked);
  const suggestion=matchCandidates(report,[{...row,folder:"Patch",project:17}])[0];
  assert(!suggestion.exact);
});
test("PAK family uses actual filename and handles disabled companions",()=>{
  const pak={...zip,suggestedLane:"vanilla_pak",detectedFilesPreview:["~mods/Compass_P.pak"]};
  const m={...row,folder:"021_Compass_P.pak.disabled"};
  assert(matchCandidates(pak,[m])[0].exact);
  assert.deepEqual(matchCandidates({...pak,detectedFilesPreview:["Other.pak"]},[m]),[]);
});
test("inferred license/README metadata never claims Same ID.txt or blocks UUID-staged updates",()=>{
  const inferredReport={
    ...zip,
    suggestedFolderName:"JBM",
    identity:{modId:"JBM",author:"Jonesing4Space",sourceKind:"inferred"},
  };
  const installedRow={
    id:"C:/Game/ue4ss/Mods/JBM",
    folder:"JBM",
    name:"JBM",
    identity:{modId:"JBM",sourceKind:"id_txt"},
  };
  const matches=matchCandidates(inferredReport,[installedRow]);
  assert.equal(matches.length,1);
  assert.equal(matches[0].exact,true);
  assert.equal(matches[0].blocked,"");
  assert.equal(matches[0].reason,"Same folder or file");
});
