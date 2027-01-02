// Dragonwilds: Sync Native UE4SS 4.0 Core Mod (RSDWSync/dlls/main.dll) — v3.0.0.
// Strictly event-driven, ZERO-TICK, ZERO-POLL architecture:
// - NO persistent EngineTick callback (0.00% game-thread frame overhead).
// - Game status & Discord presence updated strictly on Unreal LoadMap & replicated hooks.
// - In-game hotkey handled via UE4SS native register_keydown_event (no per-frame polling).
// - Settings Menu actions & local console commands watched via OS-blocked
//   FindFirstChangeNotificationW (0.00% CPU while idle; console uses a bOnce=true one-shot).
// - Heartbeat written ONCE at init as `ready:<session>:<pid>` and deleted on unload (zero periodic disk writes).
// Never reads command lines or executables from game files.

#include <windows.h>
#include <bcrypt.h>

#include <DynamicOutput/DynamicOutput.hpp>
#include <Mod/CppUserModBase.hpp>
#include <Unreal/CoreUObject/UObject/Class.hpp>
#include <Unreal/CoreUObject/UObject/FStrProperty.hpp>
#include <Unreal/CoreUObject/UObject/UnrealType.hpp>
#include <Unreal/Hooks.hpp>
#include <Unreal/UFunctionStructs.hpp>
#include <Unreal/UObject.hpp>
#include <Unreal/UObjectGlobals.hpp>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <deque>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <optional>
#include <regex>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace rsdw_sync {
using namespace RC::Unreal;
namespace fs = std::filesystem;

HMODULE g_selfModule = nullptr;

std::string Narrow(std::wstring_view text) {
    if (text.empty()) return {};
    int needed = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr);
    if (needed <= 0) return {};
    std::string out(static_cast<size_t>(needed), '\0');
    WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), needed, nullptr, nullptr);
    return out;
}

std::wstring Wide(std::string_view text) {
    if (text.empty()) return {};
    int needed = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(static_cast<size_t>(needed), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), needed);
    return out;
}

std::string Trim(std::string_view sv) {
    size_t start = 0;
    while (start < sv.size() && std::isspace(static_cast<unsigned char>(sv[start]))) ++start;
    size_t end = sv.size();
    while (end > start && std::isspace(static_cast<unsigned char>(sv[end - 1]))) --end;
    return std::string(sv.substr(start, end - start));
}

bool IsRegularFileNoReparse(const fs::path& p) {
    DWORD attrs = GetFileAttributesW(p.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) return false;
    if (attrs & FILE_ATTRIBUTE_DIRECTORY) return false;
    if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) return false;
    return true;
}

std::optional<std::string> ReadFileBounded(const fs::path& p, size_t maxBytes) {
    if (!IsRegularFileNoReparse(p)) return std::nullopt;
    std::ifstream in(p, std::ios::binary);
    if (!in) return std::nullopt;
    std::string buf(maxBytes, '\0');
    in.read(buf.data(), static_cast<std::streamsize>(maxBytes));
    buf.resize(static_cast<size_t>(in.gcount()));
    return buf;
}

bool WriteFileAtomic(const fs::path& target, std::string_view content) {
    std::error_code ec;
    if (target.has_parent_path()) {
        fs::create_directories(target.parent_path(), ec);
    }
    DWORD targetAttrs = GetFileAttributesW(target.c_str());
    if (targetAttrs != INVALID_FILE_ATTRIBUTES && (targetAttrs & FILE_ATTRIBUTE_REPARSE_POINT)) {
        return false;
    }

    static std::atomic<uint64_t> counter{0};
    const uint64_t seq = ++counter;
    fs::path tmp = target;
    tmp += L".tmp." + std::to_wstring(GetCurrentProcessId()) + L"." + std::to_wstring(seq);

    HANDLE h = CreateFileW(
        tmp.c_str(),
        GENERIC_WRITE,
        0,
        nullptr,
        CREATE_ALWAYS,
        FILE_ATTRIBUTE_NORMAL,
        nullptr
    );
    if (h == INVALID_HANDLE_VALUE) return false;

    bool ok = true;
    const char* ptr = content.data();
    size_t remaining = content.size();
    while (remaining > 0) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(remaining, 1024 * 1024));
        DWORD written = 0;
        if (!WriteFile(h, ptr, chunk, &written, nullptr) || written == 0) {
            ok = false;
            break;
        }
        ptr += written;
        remaining -= written;
    }
    if (ok) {
        FlushFileBuffers(h);
    }
    CloseHandle(h);

    if (!ok) {
        DeleteFileW(tmp.c_str());
        return false;
    }
    if (!MoveFileExW(tmp.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(tmp.c_str());
        return false;
    }
    return true;
}

std::string MakeSessionId() {
    uint32_t rnd = 0;
    if (BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(&rnd), sizeof(rnd), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
        rnd = static_cast<uint32_t>(GetTickCount64() ^ (static_cast<uint64_t>(GetCurrentProcessId()) << 16));
    }
    const uint32_t suffix = 100000u + (rnd % 900000u);
    const auto now = static_cast<long long>(std::time(nullptr));
    return std::to_string(now) + "-" + std::to_string(suffix);
}

RC::Input::Key ParseFunctionKey(std::string_view key) {
    if (key == "F3") return RC::Input::Key::F3;
    if (key == "F4") return RC::Input::Key::F4;
    if (key == "F5") return RC::Input::Key::F5;
    if (key == "F6") return RC::Input::Key::F6;
    if (key == "F7") return RC::Input::Key::F7;
    if (key == "F8") return RC::Input::Key::F8;
    if (key == "F9") return RC::Input::Key::F9;
    if (key == "F10") return RC::Input::Key::F10;
    if (key == "F11") return RC::Input::Key::F11;
    return RC::Input::Key::F8;
}

bool IsAllowedAction(std::string_view action) {
    return action == "menu" || action == "profiles" || action == "nexus" || action == "captures" || action == "hud";
}

bool IsAllowedConsoleCommand(std::string_view cmd) {
    if (cmd.empty() || cmd.size() > 256) return false;
    unsigned char first = static_cast<unsigned char>(cmd[0]);
    if (!(std::isalpha(first) || first == '_')) return false;
    for (unsigned char c : cmd) {
        bool ok = std::isalnum(c) || c == '_' || c == '.' || c == '-' || c == '+' || c == '?' ||
                  c == ' ' || c == '/' || c == ':' || c == '=' || c == ',' || c == '\'' || c == '"';
        if (!ok) return false;
    }
    return true;
}

bool IsHex32(std::string_view sv) {
    if (sv.size() != 32) return false;
    for (unsigned char c : sv) {
        if (!std::isxdigit(c)) return false;
    }
    return true;
}

std::string SanitizePresenceLabel(std::string_view raw) {
    std::string label = Trim(raw);
    if (label.empty() || label.size() > 48) return {};
    for (unsigned char c : label) {
        if (c < 0x20 || c == 0x7F || c == '/' || c == '\\' || c == ':' || c == '@' || c == '=') {
            return {};
        }
    }
    static const std::regex ipv4Re(R"(\d+\.\d+\.\d+\.\d+)");
    if (std::regex_search(label, ipv4Re)) return {};
    return label;
}

bool IsGameForeground() {
    HWND fg = GetForegroundWindow();
    if (!fg) return false;
    DWORD pid = 0;
    GetWindowThreadProcessId(fg, &pid);
    return pid == GetCurrentProcessId();
}

// ---- Minimal safe UE4SS 4.0 reflection helpers ----

inline void Require(bool cond, const char* msg) {
    if (!cond) throw std::runtime_error(msg);
}

inline UObject* FindObjectByPath(const wchar_t* path) {
    return UObjectGlobals::StaticFindObject<UObject*>(nullptr, nullptr, path);
}

inline FProperty* FindProp(UObject* obj, const wchar_t* name) {
    if (!obj) return nullptr;
    auto* p = obj->GetPropertyByNameInChain(name);
    if (!p || p->GetArrayDim() != 1 || p->GetOffset_Internal() < 0 || p->GetSize() <= 0) return nullptr;
    return p;
}

inline UObject* ReadObjectProp(UObject* obj, const wchar_t* name) {
    auto* p = FindProp(obj, name);
    if (!p || !p->IsA<FObjectPropertyBase>()) return nullptr;
    return static_cast<FObjectPropertyBase*>(p)->GetObjectPropertyValue(p->ContainerPtrToValuePtr<void>(obj));
}

inline std::optional<bool> ReadBoolProp(UObject* obj, const wchar_t* name) {
    auto* p = FindProp(obj, name);
    if (!p || !p->IsA<FBoolProperty>()) return std::nullopt;
    return static_cast<FBoolProperty*>(p)->GetPropertyValue(p->ContainerPtrToValuePtr<void>(obj));
}

inline std::optional<std::string> ReadFStringFromMemory(const void* mem) {
    if (!mem) return std::nullopt;
    const auto& fsVal = *static_cast<const FString*>(mem);
    const auto len = fsVal.Len();
    if (len < 0 || len > 512) return std::nullopt;
    if (len == 0) return std::string();
    std::wstring_view view(*fsVal, static_cast<size_t>(len));
    if (view.ends_with(L'\0')) view.remove_suffix(1);
    return Narrow(view);
}

inline std::optional<int64_t> ReadIntLike(FProperty* p, const void* ptr) {
    if (!p || !ptr) return std::nullopt;
    if (p->IsA<FByteProperty>()) return *static_cast<const uint8*>(ptr);
    if (p->IsA<FIntProperty>()) return *static_cast<const int32*>(ptr);
    if (p->IsA<FUInt32Property>()) return *static_cast<const uint32*>(ptr);
    if (p->IsA<FInt8Property>()) return *static_cast<const int8*>(ptr);
    if (p->IsA<FInt16Property>()) return *static_cast<const int16*>(ptr);
    if (p->IsA<FUInt16Property>()) return *static_cast<const uint16*>(ptr);
    if (p->IsA<FInt64Property>()) return *static_cast<const int64*>(ptr);
    if (p->GetSize() == 1) return *static_cast<const uint8*>(ptr);
    if (p->GetSize() == 4) return *static_cast<const int32*>(ptr);
    return std::nullopt;
}

inline bool IsLiveObject(UObject* obj) {
    return obj && !obj->HasAnyFlags(static_cast<EObjectFlags>(RF_ClassDefaultObject | RF_ArchetypeObject));
}

class ReflectedCall {
    UObject* target_{};
    UFunction* fn_{};
    std::vector<unsigned char> mem_;
public:
    ReflectedCall(UObject* target, const wchar_t* fnName) : target_(target) {
        Require(target_ != nullptr, "target unavailable");
        fn_ = target_->GetFunctionByNameInChain(fnName);
        Require(fn_ && fn_->GetParmsSize() <= 32768 && fn_->GetStructureSize() >= fn_->GetParmsSize() &&
                    fn_->GetStructureSize() <= 65536,
                "function layout unavailable");
        Require(!fn_->HasAnyFunctionFlags(FUNC_Net), "unexpected RPC");
        mem_.resize(std::max<size_t>(16, fn_->GetStructureSize()));
        fn_->InitializeStruct(mem_.data());
    }
    ~ReflectedCall() {
        if (fn_) fn_->DestroyStruct(mem_.data());
    }
    ReflectedCall(const ReflectedCall&) = delete;

    FProperty* Field(const wchar_t* name, bool optional = false) {
        auto* p = fn_->FindProperty(FName(name, FNAME_Add));
        if (!p && optional) return nullptr;
        Require(p && p->HasAnyPropertyFlags(CPF_Parm) && p->GetArrayDim() == 1 && p->GetOffset_Internal() >= 0 &&
                    p->GetSize() > 0 && p->GetOffset_Internal() + p->GetSize() <= fn_->GetParmsSize(),
                "parameter mismatch");
        return p;
    }

    void SetObject(const wchar_t* name, UObject* val) {
        auto* p = Field(name);
        Require(p->IsA<FObjectPropertyBase>(), "object param mismatch");
        p->CopyCompleteValue(p->ContainerPtrToValuePtr<void>(mem_.data()), &val);
    }

    void SetString(const wchar_t* name, const std::wstring& val) {
        auto* p = Field(name);
        Require(p->IsA<FStrProperty>(), "string param mismatch");
        *static_cast<FString*>(p->ContainerPtrToValuePtr<void>(mem_.data())) = FString(val.c_str());
    }

    void SetBoolIfPresent(const wchar_t* name, bool val) {
        auto* p = Field(name, true);
        if (p && p->IsA<FBoolProperty>()) {
            static_cast<FBoolProperty*>(p)->SetPropertyValue(p->ContainerPtrToValuePtr<void>(mem_.data()), val);
        }
    }

    bool GetBool(const wchar_t* name = L"ReturnValue") {
        auto* p = Field(name);
        Require(p->IsA<FBoolProperty>(), "bool result mismatch");
        return static_cast<FBoolProperty*>(p)->GetPropertyValue(p->ContainerPtrToValuePtr<void>(mem_.data()));
    }

    void Invoke() { target_->ProcessEvent(fn_, mem_.data()); }
};

bool CallKismetBool(UObject* worldContext, const wchar_t* fnName) {
    auto* ksl = FindObjectByPath(L"/Script/Engine.Default__KismetSystemLibrary");
    Require(ksl != nullptr, "KismetSystemLibrary missing");
    ReflectedCall call(ksl, fnName);
    call.SetObject(L"WorldContextObject", worldContext);
    call.Invoke();
    return call.GetBool();
}

UObject* FindLocalPlayerController() {
    std::vector<UObject*> pcs;
    UObjectGlobals::FindAllOf(STR("PlayerController"), pcs);
    for (UObject* pc : pcs) {
        if (!IsLiveObject(pc)) continue;
        try {
            ReflectedCall isLocal(pc, L"IsLocalPlayerController");
            isLocal.Invoke();
            if (isLocal.GetBool()) return pc;
        } catch (...) {
        }
    }
    return nullptr;
}

UObject* FindGameState() {
    std::vector<UObject*> states;
    UObjectGlobals::FindAllOf(STR("GameStateBase"), states);
    for (UObject* st : states) {
        if (IsLiveObject(st)) return st;
    }
    return nullptr;
}

struct PendingConsoleJob {
    std::string id;
    std::string command;
};

class RsdwSyncMod final : public RC::CppUserModBase {
public:
    RsdwSyncMod() {
        ModName = STR("RSDWSync");
        ModVersion = STR("3.0.0");
        ModDescription = STR("Dragonwilds: Sync zero-tick native UE4SS core integration (event-driven presence, hotkey, console bridge).");
        ModAuthors = STR("J4S");
    }

    ~RsdwSyncMod() override {
        shuttingDown_.store(true, std::memory_order_release);
        if (stopEvent_) {
            SetEvent(stopEvent_);
        }
        if (watcherThread_.joinable()) {
            watcherThread_.join();
        }
        if (stopEvent_) {
            CloseHandle(stopEvent_);
            stopEvent_ = nullptr;
        }
        for (auto id : engineHooks_) {
            RC::Unreal::Hook::UnregisterCallback(id);
        }
        if (!root_.empty()) {
            DeleteFileW((root_ / L"heartbeat").c_str());
        }
    }

    void on_unreal_init() override {
        wchar_t modulePath[32768]{};
        if (!g_selfModule || !GetModuleFileNameW(g_selfModule, modulePath, 32768)) {
            RC::Output::send(STR("[RSDWSync] Could not resolve module directory.\n"));
            return;
        }
        // Mods/RSDWSync/dlls/main.dll -> Mods/RSDWSync
        root_ = fs::path(modulePath).parent_path().parent_path();
        session_ = MakeSessionId();
        LoadHotkey();
        EnsureHotkeyRegistered(activeHotkey_.load(std::memory_order_acquire));

        // Purely event-driven Unreal hooks — NO persistent EngineTick callback!
        RC::Unreal::Hook::FCallbackOptions opts{};
        opts.bReadonly = true;
        opts.OwnerModName = STR("RSDWSync");

        opts.HookName = STR("LoadMapPre");
        engineHooks_.push_back(RC::Unreal::Hook::RegisterLoadMapPreCallback(
            [this](auto&, UEngine*, FWorldContext&, FURL, UPendingNetGame*, FString&) {
                if (shuttingDown_.load(std::memory_order_acquire)) return;
                {
                    std::lock_guard<std::mutex> lock(presenceMutex_);
                    serverName_.clear();
                }
                PublishPresence("menu", std::nullopt, "");
            },
            opts
        ));

        opts.HookName = STR("LoadMapPost");
        engineHooks_.push_back(RC::Unreal::Hook::RegisterLoadMapPostCallback(
            [this](auto&, UEngine*, FWorldContext&, FURL, UPendingNetGame*, FString&) {
                if (shuttingDown_.load(std::memory_order_acquire)) return;
                TryInstallGameplayHooks();
                UpdatePresence();
            },
            opts
        ));

        // Attempt immediate hook registration in case classes are already loaded (e.g., hot reload).
        TryInstallGameplayHooks();

        // Write session identity ONCE (zero periodic heartbeat writes).
        WriteSessionMarker();
        WriteSettingsMenuStatus();
        UpdatePresence();

        // Start a single OS-blocked directory change watcher (0.00% CPU while idle).
        stopEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        if (stopEvent_) {
            watcherThread_ = std::thread([this]() { WatchDirectoryLoop(); });
        }

        RC::Output::send(STR("[RSDWSync] Zero-tick native UE4SS core integration v3.0.0 ready.\n"));
    }

private:
    fs::path root_;
    std::string session_;
    std::string lastPresence_;
    std::string lastConsoleRequest_;
    std::string serverName_;

    std::atomic<uint8_t> activeHotkey_{static_cast<uint8_t>(RC::Input::Key::F8)};
    std::atomic<uint32_t> registeredKeysMask_{0};
    std::atomic<bool> hooksInstalled_{false};
    std::atomic<bool> shuttingDown_{false};
    std::atomic<bool> consoleTickScheduled_{false};

    fs::file_time_type lastHotkeyTime_{};
    fs::file_time_type lastAskTime_{};

    std::mutex presenceMutex_;
    std::mutex consoleMutex_;
    std::deque<PendingConsoleJob> consoleQueue_;

    HANDLE stopEvent_ = nullptr;
    std::thread watcherThread_;
    std::vector<RC::Unreal::Hook::GlobalCallbackId> engineHooks_;

    bool IsEnabled() const {
        return IsRegularFileNoReparse(root_ / L"enabled.txt");
    }

    void EnsureHotkeyRegistered(uint8_t keyByte) {
        if (keyByte < static_cast<uint8_t>(RC::Input::Key::F3) || keyByte > static_cast<uint8_t>(RC::Input::Key::F11)) {
            return;
        }
        const uint32_t bit = 1u << (keyByte - static_cast<uint8_t>(RC::Input::Key::F3));
        if ((registeredKeysMask_.fetch_or(bit, std::memory_order_acq_rel) & bit) != 0) {
            return;
        }
        const auto targetKey = static_cast<RC::Input::Key>(keyByte);
        try {
            register_keydown_event(targetKey, [this, keyByte]() {
                if (shuttingDown_.load(std::memory_order_acquire)) return;
                if (activeHotkey_.load(std::memory_order_acquire) != keyByte) return;
                if (!IsGameForeground() || !IsEnabled()) return;
                SendLauncherAction("menu");
            });
        } catch (...) {
        }
    }

    void LoadHotkey() {
        const fs::path p = root_ / L"hotkey.txt";
        std::error_code ec;
        auto mtime = fs::last_write_time(p, ec);
        if (!ec && mtime == lastHotkeyTime_) return;
        if (!ec) lastHotkeyTime_ = mtime;

        RC::Input::Key next = RC::Input::Key::F8;
        if (auto raw = ReadFileBounded(p, 64)) {
            std::string trimmed = Trim(*raw);
            if (!trimmed.empty()) {
                next = ParseFunctionKey(trimmed);
            }
        }
        const uint8_t keyByte = static_cast<uint8_t>(next);
        activeHotkey_.store(keyByte, std::memory_order_release);
        EnsureHotkeyRegistered(keyByte);
    }

    void SendLauncherAction(std::string_view action) {
        if (!IsAllowedAction(action) || !IsEnabled()) return;
        WriteFileAtomic(root_ / L"launcher.request", action);
    }

    void WriteSessionMarker() {
        const std::string marker = "ready:" + session_ + ":" + std::to_string(GetCurrentProcessId());
        WriteFileAtomic(root_ / L"heartbeat", marker);
    }

    void WriteSettingsMenuStatus() {
        WriteFileAtomic(root_ / L"sm.status.json", R"({"status":"Zero-tick native C++ v3.0.0 ready","state":"on"})");
    }

    void CheckSettingsMenuAsk() {
        const fs::path askPath = root_ / L"sm.ask.json";
        std::error_code ec;
        auto mtime = fs::last_write_time(askPath, ec);
        if (ec || mtime == lastAskTime_) return;
        lastAskTime_ = mtime;

        auto text = ReadFileBounded(askPath, 4096);
        if (!text) return;

        // Minimal safe parser for {"serial": N, "query": {"action": "<allowed>"}}
        static const std::regex serialRe(R"RE("serial"\s*:\s*(\d+))RE");
        static const std::regex actionRe(R"RE("action"\s*:\s*"([a-z]+)")RE");
        std::smatch sm, am;
        if (!std::regex_search(*text, sm, serialRe)) return;
        const std::string serial = sm[1].str();
        if (std::regex_search(*text, am, actionRe) && IsAllowedAction(am[1].str())) {
            SendLauncherAction(am[1].str());
            WriteFileAtomic(root_ / L"sm.answer.json", "{\"serial\":" + serial + ",\"result\":{\"ok\":true}}");
        } else {
            WriteFileAtomic(root_ / L"sm.answer.json", "{\"serial\":" + serial + ",\"result\":{\"error\":\"unknown action\"}}");
        }
    }

    void TryInstallGameplayHooks() {
        if (hooksInstalled_.load(std::memory_order_acquire)) return;
        auto noop = [](UnrealScriptFunctionCallableContext&, void*) {};
        auto onStateEvent = [this](UnrealScriptFunctionCallableContext&, void*) {
            if (shuttingDown_.load(std::memory_order_acquire)) return;
            UpdatePresence();
        };

        const wchar_t* paths[] = {
            L"/Script/Engine.PlayerController:ClientRestart",
            L"/Script/Dominion.DominionGameStateBase:OnRep_WorldInfo",
            L"/Script/Dominion.DominionGameStateBase:OnRep_IsWorldLoadedAroundFirstPlayer",
            L"/Script/Dominion.SurvivalDifficultyComponent:OnRep_DifficultySettings",
        };
        int installedCount = 0;
        for (const wchar_t* path : paths) {
            if (auto* fn = static_cast<UFunction*>(FindObjectByPath(path))) {
                try {
                    UObjectGlobals::RegisterHook(fn, noop, onStateEvent, nullptr);
                    ++installedCount;
                } catch (...) {
                }
            }
        }
        if (auto* adminFn = static_cast<UFunction*>(FindObjectByPath(L"/Script/Dominion.DominionPlayerController:Client_ReceiveAdminInfo"))) {
            try {
                UObjectGlobals::RegisterHook(
                    adminFn,
                    noop,
                    [this](UnrealScriptFunctionCallableContext& ctx, void*) {
                        if (shuttingDown_.load(std::memory_order_acquire)) return;
                        ExtractAdminServerName(ctx);
                        UpdatePresence();
                    },
                    nullptr
                );
                ++installedCount;
            } catch (...) {
            }
        }
        if (installedCount >= 2) {
            hooksInstalled_.store(true, std::memory_order_release);
        }
    }

    void ExtractAdminServerName(UnrealScriptFunctionCallableContext& ctx) {
        try {
            auto* fn = ctx.TheStack.CurrentNativeFunction();
            if (!fn || !ctx.TheStack.Locals()) return;
            for (FProperty* prop : TFieldRange<FProperty>(fn, EFieldIterationFlags::IncludeDeprecated)) {
                if (!prop->HasAnyPropertyFlags(CPF_Parm) || prop->HasAnyPropertyFlags(CPF_ReturnParm)) continue;
                if (prop->IsA<FStructProperty>()) {
                    auto* sp = static_cast<FStructProperty*>(prop);
                    UScriptStruct* st = sp->GetStruct();
                    void* structMem = prop->ContainerPtrToValuePtr<void>(ctx.TheStack.Locals());
                    if (!st || !structMem) continue;
                    if (auto* nameProp = st->FindProperty(FName(L"ServerName", FNAME_Add))) {
                        if (nameProp->IsA<FStrProperty>()) {
                            if (auto val = ReadFStringFromMemory(nameProp->ContainerPtrToValuePtr<void>(structMem))) {
                                if (!val->empty()) {
                                    std::lock_guard<std::mutex> lock(presenceMutex_);
                                    serverName_ = *val;
                                }
                            }
                        }
                    }
                }
            }
        } catch (...) {
        }
    }

    void PublishPresence(std::string_view mode, std::optional<int64_t> difficulty, std::string_view rawLabel) {
        std::string label = SanitizePresenceLabel(rawLabel);
        std::string data = session_ + "\n" + std::string(mode) + "\n" +
                           (difficulty ? std::to_string(*difficulty) : "-") + "\n" + label + "\n";
        std::lock_guard<std::mutex> lock(presenceMutex_);
        if (data == lastPresence_ || !IsEnabled()) return;
        if (WriteFileAtomic(root_ / L"Presence" / L"current.txt", data)) {
            lastPresence_ = std::move(data);
        }
    }

    void UpdatePresence() {
        try {
            UObject* state = FindGameState();
            UObject* pc = FindLocalPlayerController();
            if (!state || !pc) return;

            auto* domPcClass = static_cast<UClass*>(FindObjectByPath(L"/Script/Dominion.DominionPlayerController"));
            if (!domPcClass) return;
            if (!pc->IsA(domPcClass)) {
                PublishPresence("menu", std::nullopt, "");
                return;
            }

            std::string mode = "client";
            if (ReadBoolProp(state, L"bIsDedicatedServer").value_or(false)) {
                mode = "dedicated";
            } else if (CallKismetBool(pc, L"IsStandalone")) {
                mode = "solo";
            } else if (CallKismetBool(pc, L"IsServer")) {
                mode = "hosting";
            }

            std::optional<int64_t> difficulty;
            if (UObject* diffComp = ReadObjectProp(state, L"SurvivalDifficultyComponent")) {
                if (auto* repProp = FindProp(diffComp, L"ReplicatedDifficultySettings")) {
                    if (repProp->IsA<FStructProperty>()) {
                        auto* sp = static_cast<FStructProperty*>(repProp);
                        if (UScriptStruct* st = sp->GetStruct()) {
                            void* structMem = repProp->ContainerPtrToValuePtr<void>(diffComp);
                            if (auto* dProp = st->FindProperty(FName(L"Difficulty", FNAME_Add))) {
                                difficulty = ReadIntLike(dProp, dProp->ContainerPtrToValuePtr<void>(structMem));
                            }
                        }
                    }
                }
            }

            std::string label;
            if (mode != "solo") {
                if (mode == "dedicated") {
                    std::lock_guard<std::mutex> lock(presenceMutex_);
                    label = serverName_;
                }
                if (label.empty()) {
                    if (auto* wiProp = FindProp(state, L"WorldInfo")) {
                        if (wiProp->IsA<FStructProperty>()) {
                            auto* sp = static_cast<FStructProperty*>(wiProp);
                            if (UScriptStruct* st = sp->GetStruct()) {
                                void* structMem = wiProp->ContainerPtrToValuePtr<void>(state);
                                if (auto* wnProp = st->FindProperty(FName(L"WorldName", FNAME_Add))) {
                                    if (wnProp->IsA<FStrProperty>()) {
                                        if (auto val = ReadFStringFromMemory(wnProp->ContainerPtrToValuePtr<void>(structMem))) {
                                            label = *val;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            PublishPresence(mode, difficulty, label);
        } catch (...) {
        }
    }

    void ReplyConsole(std::string_view id, std::string_view status) {
        WriteFileAtomic(root_ / L"console.reply", std::string(id) + " " + std::string(status));
        RC::Output::send(STR("[RSDWSync] Console: {}\n"), Wide(status));
    }

    std::string DispatchConsoleCommand(std::string_view command) {
        try {
            UObject* pc = FindLocalPlayerController();
            if (!pc) return "no-player";
            UObject* ksl = FindObjectByPath(L"/Script/Engine.Default__KismetSystemLibrary");
            if (!ksl) return "no-library";
            ReflectedCall call(ksl, L"ExecuteConsoleCommand");
            call.SetObject(L"WorldContextObject", pc);
            call.SetString(L"Command", Wide(command));
            call.SetObject(L"SpecificPlayer", pc);
            call.SetBoolIfPresent(L"bWriteToLog", true);
            call.Invoke();
            return "dispatched";
        } catch (...) {
            return "failed";
        }
    }

    void DrainConsoleQueueOnGameThread() {
        consoleTickScheduled_.store(false, std::memory_order_release);
        if (shuttingDown_.load(std::memory_order_acquire)) return;
        std::deque<PendingConsoleJob> batch;
        {
            std::lock_guard<std::mutex> lock(consoleMutex_);
            batch.swap(consoleQueue_);
        }
        for (const auto& job : batch) {
            const std::string result = DispatchConsoleCommand(job.command);
            ReplyConsole(job.id, result);
        }
    }

    void ScheduleOneShotConsoleDrain() {
        if (consoleTickScheduled_.exchange(true, std::memory_order_acq_rel)) {
            return;
        }
        RC::Unreal::Hook::FCallbackOptions onceOpts{};
        onceOpts.bOnce = true;
        onceOpts.bReadonly = true;
        onceOpts.OwnerModName = STR("RSDWSync");
        onceOpts.HookName = STR("ConsoleOnce");
        RC::Unreal::Hook::RegisterEngineTickPostCallback(
            [this](auto&, UEngine*, float, bool) { DrainConsoleQueueOnGameThread(); },
            onceOpts
        );
    }

    void ProcessConsoleRequest() {
        auto ticketOpt = ReadFileBounded(root_ / L"console.request", 400);
        if (!ticketOpt || *ticketOpt == lastConsoleRequest_) return;
        const std::string ticket = *ticketOpt;
        lastConsoleRequest_ = ticket;

        // Format: <sid> <32-hex-id> <deadline_epoch> <command>
        const size_t sp1 = ticket.find(' ');
        if (sp1 == std::string::npos) return;
        const size_t sp2 = ticket.find(' ', sp1 + 1);
        if (sp2 == std::string::npos) return;
        const size_t sp3 = ticket.find(' ', sp2 + 1);
        if (sp3 == std::string::npos || sp3 + 1 >= ticket.size()) return;

        const std::string_view sid(ticket.data(), sp1);
        const std::string_view id(ticket.data() + sp1 + 1, sp2 - sp1 - 1);
        const std::string_view deadlineStr(ticket.data() + sp2 + 1, sp3 - sp2 - 1);
        const std::string_view command(ticket.data() + sp3 + 1, ticket.size() - sp3 - 1);

        if (sid != session_ || !IsHex32(id) || !IsEnabled()) return;

        long long deadline = 0;
        try {
            size_t pos = 0;
            deadline = std::stoll(std::string(deadlineStr), &pos, 10);
            if (pos != deadlineStr.size()) return;
        } catch (...) {
            return;
        }
        const long long ttl = deadline - static_cast<long long>(std::time(nullptr));
        if (ttl < 0 || ttl > 5) return;

        // Re-verify the request file wasn't replaced mid-parse
        if (ReadFileBounded(root_ / L"console.request", 400) != ticket) return;

        if (!IsAllowedConsoleCommand(command)) {
            ReplyConsole(id, "invalid");
            return;
        }

        {
            std::lock_guard<std::mutex> lock(consoleMutex_);
            consoleQueue_.push_back(PendingConsoleJob{std::string(id), std::string(command)});
        }
        ScheduleOneShotConsoleDrain();
    }

    // Kernel-blocked directory change watcher: sleeps with INFINITE timeout (0.00% CPU)
    // and wakes ONLY when hotkey.txt, sm.ask.json, or console.request changes, or on unload.
    void WatchDirectoryLoop() {
        HANDLE changeHandle = FindFirstChangeNotificationW(
            root_.c_str(),
            FALSE,
            FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE
        );
        if (changeHandle == INVALID_HANDLE_VALUE) {
            return;
        }
        HANDLE handles[2] = { stopEvent_, changeHandle };
        while (!shuttingDown_.load(std::memory_order_acquire)) {
            DWORD waitRes = WaitForMultipleObjects(2, handles, FALSE, INFINITE);
            if (waitRes != WAIT_OBJECT_0 + 1) {
                break;
            }
            if (shuttingDown_.load(std::memory_order_acquire)) {
                break;
            }
            LoadHotkey();
            CheckSettingsMenuAsk();
            ProcessConsoleRequest();
            if (!FindNextChangeNotification(changeHandle)) {
                break;
            }
        }
        FindCloseChangeNotification(changeHandle);
    }
};

} // namespace rsdw_sync

extern "C" __declspec(dllexport) RC::CppUserModBase* start_mod() {
    return new rsdw_sync::RsdwSyncMod();
}

extern "C" __declspec(dllexport) void uninstall_mod(RC::CppUserModBase* mod) {
    delete mod;
}

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        rsdw_sync::g_selfModule = module;
        DisableThreadLibraryCalls(module);
    }
    return TRUE;
}
