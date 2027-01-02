-- Run with Lua 5.4 from app-tauri. All runtime file operations are in memory.
local chunk = assert(loadfile("companion/RSDWSync/Scripts/main.lua"))
local values, requests, files = {}, {}, { ["enabled.txt"] = "", ["hotkey.txt"] = "F8" }
ModRef = {GetSharedVariable = function(_, key) return values[key] end}
local tick
Key = {F8=119}
function LoopAsync(interval, callback)
    assert(interval == 200)
    tick = callback
end
function RegisterKeyBind() error("simulated key conflict") end
local original = io.open
io.open = function(path, mode)
    local key = path:match("([^/]+)$")
    if mode == "r" and not files[key] then return nil end
    return {
        close=function() end,
        read=function() return files[key] end,
        write=function(_,data)
            files[key] = data
            if key == "launcher.request" then requests[#requests+1] = data end
        end,
    }
end
local function press(action, sequence)
    for _,ns in ipairs({"SettingsMenu", "ModMenu"}) do
        values[ns..".RSDWSync._action"] = action
        values[ns..".RSDWSync._actionSeq"] = sequence
    end
    assert(not tick())
    assert(not tick())
end
chunk()
assert(not tick() and files.heartbeat == "ready")
for i,name in ipairs({"menu","profiles","nexus","captures","hud","hud"}) do
    press(name, 1790000000000+i)
    assert(#requests == i and requests[i] == name)
end
chunk()
tick()
assert(#requests == 6)
press("unrecognized", 1790000000010)
assert(#requests == 6)
values["ModMenu.RSDWSync.action"]="menu#42"
tick()
tick()
assert(#requests==7 and requests[7]=="menu")
files["enabled.txt"]=nil
press("profiles",1790000000011)
assert(#requests==7)
files["enabled.txt"] = ""
local executed, queued = {}, nil
function ExecuteInGameThread(fn) queued = fn end
local pc = {IsValid=function()return true end, IsLocalPlayerController=function()return true end}
package.loaded.UEHelpers = {
    GetPlayerController=function() return pc end,
    GetKismetSystemLibrary=function() return {
        IsValid=function()return true end,
        ExecuteConsoleCommand=function(_,context,line,controller)
            assert(context==pc and controller==pc)
            executed[#executed+1] = line
        end
    } end
}
chunk()
tick()
local session = assert(files.heartbeat:match("^ready:(.+)$"))
local function send(cmd, age, sid)
    queued = nil
    files["console.reply"] = nil
    files["console.request"] = (sid or session) .. " " .. string.rep("a",32) .. " " .. (os.time()+age) .. " " .. cmd
    tick()
end
send("stat fps", 4)
assert(queued and #executed == 0)
queued()
assert(executed[1]=="stat fps" and files["console.reply"]:match(" dispatched$"))
queued=nil
tick()
assert(not queued)
send("foo | bar", 4)
assert(not queued and files["console.reply"]:match(" invalid$"))
send("stat unit", -2)
assert(not queued)
send("stat unit", 4, "123-1")
assert(not queued)
send("stat unit", 4)
files["enabled.txt"]=nil
queued()
assert(#executed==1)
files["enabled.txt"]=""
send("settingsmenu open MyMod", 4)
pc=nil
queued()
assert(#executed==1 and files["console.reply"]:match(" no%-player$"))
print("Console game thread, acknowledgement, rejection, expiry, reload, disable and no-player passed")
io.open=original
print("Companion heartbeat, Settings Menu, legacy actions, repeat presses, reload and disable passed")
