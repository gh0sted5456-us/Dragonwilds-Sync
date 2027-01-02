import test from "node:test";
import assert from "node:assert/strict";
import {chooseProfile, readChoice, rememberChoice} from "../src/lib/storeProfiles.ts";

function webStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key,value) => values.set(key,value),
    removeItem: key => values.delete(key),
  };
}

const profile = (id,storePlatform,extra={}) => ({id,storePlatform,targetStores:[storePlatform],...extra});
const steam = profile("s","steam",{isActive:true});
const xbox = profile("x","gamepass");
const epic = profile("e","epic");
const shared = profile("shared","epic",{targetStores:["steam","epic"]});

test("each storefront restores its own selection, including As installed",()=>{
  const db=webStorage();
  rememberChoice(db,"steam",shared,false);
  rememberChoice(db,"gamepass",xbox,true);
  rememberChoice(db,"epic",epic,false);
  for(const [store,p,direct] of [["steam",shared,false],["epic",epic,false],["gamepass",xbox,true]]){
    const saved=readChoice(db,store);
    assert.equal(chooseProfile([steam,epic,xbox,shared],store,saved.id),p);
    assert.equal(saved.direct,direct);
  }
});

test("missing or deleted selections prefer a profile for that store",()=>{
  assert.equal(chooseProfile([steam,xbox],"gamepass","removed"),xbox);
  assert.equal(chooseProfile([steam,shared],"epic",null),shared);
  assert.equal(chooseProfile([],"steam","removed"),null);
});

test("opening a dedicated server does not replace the gaming selection",()=>{
  const db=webStorage();
  const host=profile("host","steam",{isServerProfile:true,serverWorldId:"local"});
  const remote=profile("remote","gamepass",{isServerProfile:true,syncEndpoint:"https://host.example"});
  rememberChoice(db,"steam",steam,false);
  rememberChoice(db,"steam",host,false);
  assert.equal(readChoice(db,"steam").id,steam.id);
  assert.equal(chooseProfile([host,remote,steam],"steam","remote"),steam);
  assert.equal(chooseProfile([host,remote,steam],"gamepass","remote"),remote);
});

test("the old global As installed option migrates to one storefront",()=>{
  const db=webStorage();
  db.setItem("sync.asInstalled","yes");
  assert.equal(readChoice(db,"epic").direct,true);
  rememberChoice(db,"epic",epic,true);
  assert.equal(readChoice(db,"steam").direct,false);
  db.setItem("sync.profile.v1.steam","broken");
  assert.deepEqual(readChoice(db,"steam"),{id:null,direct:false});
});
