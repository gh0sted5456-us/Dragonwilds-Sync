# Offline game hooks. No live game, credentials, Discord or file I/O.
from pathlib import Path
from lupa.lua54 import LuaRuntime
runtime=LuaRuntime()
runtime.execute(r"""
events, writes, reads, pollers = {}, {}, 0, 0
local script = debug.getinfo
debug.getinfo=function()return {source="@fixture/Scripts/main.lua"}end
local valid=function()return true end
local pc={IsValid=valid,IsLocalPlayerController=valid,IsA=function()return inWorld end}
local library={IsStandalone=function()return solo end,IsServer=function()return hosting end}
state={IsValid=valid,bIsDedicatedServer=false,WorldInfo={WorldName={ToString=function()return "Camp" end}},SurvivalDifficultyComponent={IsValid=valid,ReplicatedDifficultySettings={Difficulty=1}}}
package.loaded.UEHelpers={GetGameStateBase=function()reads=reads+1;return state end,GetPlayerController=function()return pc end,GetKismetSystemLibrary=function()return library end}
function ExecuteInGameThread(callback)callback()end
function StaticFindObject()return {IsValid=valid}end
function RegisterHook(path,pre,post)events[path:match(":(.+)")] = post or pre end
function RegisterLoadMapPreHook(cb)events.reset=cb end
function RegisterLoadMapPostHook(cb)events.loaded=cb end
function LoopAsync(_,cb) pollers=pollers+1;events.shortcut=cb end
io.open=function(path,mode)
  if path:match("enabled.txt$") then return {read=function()return "" end,close=valid} end
  if mode=="w" then
    return {write=function(_,text)if path:match("current.txt$")then table.insert(writes,text)end end,close=valid}
  end
end
""")
runtime.execute(Path("companion/RSDWSync/Scripts/main.lua").read_text(encoding="utf8"))
runtime.execute(r"""
assert(pollers==1 and writes[1]:find("\nmenu\n"))
inWorld=true;solo=true
events.ClientRestart()
assert(writes[#writes]:find("\nsolo\n1\n\n"))
local n=reads
for i=1,20 do events.shortcut() end
assert(reads==n)
solo=false;hosting=true
events.loaded()
assert(writes[#writes]:find("\nhosting\n1\nCamp\n"))
hosting=false;state.SurvivalDifficultyComponent.ReplicatedDifficultySettings.Difficulty=2
events.OnRep_DifficultySettings()
assert(writes[#writes]:find("\nclient\n2\nCamp\n"))
state.bIsDedicatedServer=true
events.Client_ReceiveAdminInfo(nil,{get=function()return {ServerName={ToString=function()return "River" end}}end})
assert(writes[#writes]:find("\ndedicated\n2\nRiver\n"))
events.reset()
assert(writes[#writes]:find("\nmenu\n"))
""")
print("Lua presence events, transitions, privacy and no tick-based world reads passed.")
