import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Eye,
  FolderOpen,
  Gamepad2,
  Loader2,
  Monitor,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Volume2,
} from "lucide-react";
import { api } from "../lib/tauri";
import type { GamePlatform, GameSettingsSnapshot, IniKeyValue } from "../types";

interface Props {
  activeStore: GamePlatform;
  onNotify?: (msg: string) => void;
}

type CategoryTab = "display" | "quality" | "audio" | "gameplay" | "accessibility" | "ini";

const DOMINION_SEC = "/Script/Dominion.DominionUserSettings";
const SCALABILITY_SEC = "ScalabilityGroups";
const ACCESSIBILITY_SEC = "/Script/Dominion.DominionAccessibilitySettings";

const QUALITY_LEVELS = [
  { value: "0", label: "Low" },
  { value: "1", label: "Medium" },
  { value: "2", label: "High" },
  { value: "3", label: "Very High" },
  { value: "4", label: "Epic" },
  { value: "5", label: "Ultra / Max" },
];

const SCALABILITY_LEVELS = [
  { value: "0", label: "Low (0)" },
  { value: "1", label: "Medium (1)" },
  { value: "2", label: "High (2)" },
  { value: "3", label: "Epic (3)" },
  { value: "4", label: "Cinematic (4)" },
];

const RESOLUTION_PRESETS = [
  "1280x720",
  "1600x900",
  "1920x1080",
  "2560x1080",
  "2560x1440",
  "3440x1440",
  "3840x2160",
];

function entryKey(section: string, key: string) {
  return `${section.toLowerCase()}::${key.toLowerCase()}`;
}

export function GameSettingsView({ activeStore, onNotify }: Props) {
  const [snapshot, setSnapshot] = useState<GameSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<CategoryTab>("display");
  const [draft, setDraft] = useState<Record<string, IniKeyValue>>({});
  const [engineDraft, setEngineDraft] = useState<string | null>(null);
  const [iniFilter, setIniFilter] = useState("");
  const [savedFlash, setSavedFlash] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const snap = await api.readGameSettings(activeStore);
      setSnapshot(snap);
      setDraft({});
      setEngineDraft(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [activeStore]);

  useEffect(() => {
    void load();
  }, [load]);

  const baseMap = useMemo(() => {
    const map: Record<string, IniKeyValue> = {};
    for (const e of snapshot?.entries ?? []) {
      map[entryKey(e.section, e.key)] = e;
    }
    return map;
  }, [snapshot]);

  const getVal = useCallback(
    (section: string, key: string, fallback = "") => {
      const k = entryKey(section, key);
      if (k in draft) return draft[k].value;
      if (k in baseMap) return baseMap[k].value;
      return fallback;
    },
    [baseMap, draft]
  );

  const getBool = (section: string, key: string, fallback = false) => {
    const raw = getVal(section, key, fallback ? "True" : "False");
    return raw.toLowerCase() === "true" || raw === "1";
  };

  const getNum = (section: string, key: string, fallback = 0) => {
    const n = Number(getVal(section, key, String(fallback)));
    return Number.isFinite(n) ? n : fallback;
  };

  const setVal = (section: string, key: string, value: string) => {
    const k = entryKey(section, key);
    setDraft((prev) => {
      const orig = baseMap[k]?.value;
      if (orig === value) {
        const next = { ...prev };
        delete next[k];
        return next;
      }
      return { ...prev, [k]: { section, key, value } };
    });
  };

  const setBool = (section: string, key: string, checked: boolean) => {
    setVal(section, key, checked ? "True" : "False");
  };

  const dirtyCount =
    Object.keys(draft).length +
    (engineDraft !== null && engineDraft !== (snapshot?.engineIniText ?? "") ? 1 : 0);

  async function handleSave() {
    if (!snapshot || dirtyCount === 0) return;
    setSaving(true);
    setError(null);
    try {
      const updates = Object.values(draft);
      const next = await api.saveGameSettings({
        platform: activeStore,
        updates,
        engineIniText:
          engineDraft !== null && engineDraft !== snapshot.engineIniText
            ? engineDraft
            : null,
      });
      setSnapshot(next);
      setDraft({});
      setEngineDraft(null);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2400);
      onNotify?.(`Saved ${updates.length || 1} RuneScape: Dragonwilds setting${updates.length === 1 ? "" : "s"}.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  const resX = getVal(DOMINION_SEC, "ResolutionSizeX", "1920");
  const resY = getVal(DOMINION_SEC, "ResolutionSizeY", "1080");
  const currentRes = `${resX}x${resY}`;

  const tabs: { id: CategoryTab; label: string; icon: typeof Monitor }[] = [
    { id: "display", label: "Display & Graphics", icon: Monitor },
    { id: "quality", label: "Quality & Scalability", icon: Sparkles },
    { id: "audio", label: "Audio", icon: Volume2 },
    { id: "gameplay", label: "Gameplay & Camera", icon: Gamepad2 },
    { id: "accessibility", label: "Accessibility & HUD", icon: Eye },
    { id: "ini", label: "Raw INI & Engine.ini", icon: Terminal },
  ];

  const allEntriesMerged = useMemo(() => {
    const merged: IniKeyValue[] = [];
    const seen = new Set<string>();
    for (const e of snapshot?.entries ?? []) {
      const k = entryKey(e.section, e.key);
      seen.add(k);
      merged.push(draft[k] ?? e);
    }
    for (const [k, v] of Object.entries(draft)) {
      if (!seen.has(k)) merged.push(v);
    }
    if (!iniFilter.trim()) return merged;
    const q = iniFilter.toLowerCase().trim();
    return merged.filter(
      (e) =>
        e.section.toLowerCase().includes(q) ||
        e.key.toLowerCase().includes(q) ||
        e.value.toLowerCase().includes(q)
    );
  }, [snapshot, draft, iniFilter]);

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300">
              <SlidersHorizontal size={18} />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-zinc-50 tracking-tight">
                Game Settings
              </h1>
              <p className="text-xs text-zinc-400">
                Direct editor for RuneScape: Dragonwilds{" "}
                <code className="text-zinc-300">GameUserSettings.ini</code> &amp;{" "}
                <code className="text-zinc-300">Engine.ini</code> (
                {activeStore === "gamepass" ? "Game Pass · WinGDK" : `${activeStore.toUpperCase()} · Windows`})
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void api.openGameConfigFolder(activeStore)}
            className="inline-flex h-8 items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium whitespace-nowrap bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-200 transition-colors"
          >
            <FolderOpen size={14} />
            Open Config Folder
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || saving}
            className="inline-flex h-8 items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium whitespace-nowrap bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-200 disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Reload
          </button>
          {dirtyCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setDraft({});
                setEngineDraft(null);
              }}
              className="inline-flex h-8 items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium whitespace-nowrap bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-300 transition-colors"
            >
              <RotateCcw size={13} />
              Discard ({dirtyCount})
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || dirtyCount === 0}
            className="inline-flex h-8 items-center justify-center gap-1.5 px-4 rounded-lg text-xs font-semibold whitespace-nowrap bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40 transition-colors"
          >
            {saving ? (
              <Loader2 size={14} className="animate-spin" />
            ) : savedFlash ? (
              <Check size={14} />
            ) : (
              <Save size={14} />
            )}
            {saving
              ? "Saving…"
              : savedFlash
                ? "Saved!"
                : dirtyCount > 0
                  ? `Save Changes (${dirtyCount})`
                  : "Saved"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {!loading && snapshot && !snapshot.exists && (
        <div className="rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-xs text-amber-100">
          <strong className="font-semibold">No GameUserSettings.ini found yet</strong> at{" "}
          <code className="text-amber-200">{snapshot.gameUserSettingsPath}</code>. Launch the game once or save below to create it cleanly.
        </div>
      )}

      {/* Category Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-white/[0.07] pb-2.5">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex h-8 items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                active
                  ? "bg-amber-400/15 text-amber-200 border border-amber-400/30"
                  : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] border border-transparent"
              }`}
            >
              <Icon size={14} />
              {t.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16 text-zinc-400 text-sm gap-2">
          <Loader2 size={16} className="animate-spin" />
          Reading Dragonwilds config files…
        </div>
      ) : (
        <>
          {/* DISPLAY & GRAPHICS */}
          {tab === "display" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <SectionCard title="Display & Window">
                <SelectRow
                  label="Window Mode"
                  value={getVal(DOMINION_SEC, "FullscreenMode", "1")}
                  onChange={(v) => setVal(DOMINION_SEC, "FullscreenMode", v)}
                  options={[
                    { value: "0", label: "Fullscreen" },
                    { value: "1", label: "Borderless Windowed" },
                    { value: "2", label: "Windowed" },
                  ]}
                />
                <div className="flex items-center justify-between gap-3 py-2 border-t border-white/[0.05]">
                  <div>
                    <div className="text-xs font-medium text-zinc-200">Resolution</div>
                    <div className="text-[11px] text-zinc-500">Syncs width, height &amp; confirmed resolution</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={RESOLUTION_PRESETS.includes(currentRes) ? currentRes : "custom"}
                      onChange={(e) => {
                        if (e.target.value !== "custom") {
                          const [w, h] = e.target.value.split("x");
                          setVal(DOMINION_SEC, "ResolutionSizeX", w);
                          setVal(DOMINION_SEC, "ResolutionSizeY", h);
                        }
                      }}
                      className="bg-zinc-950/80 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100"
                    >
                      {RESOLUTION_PRESETS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                      {!RESOLUTION_PRESETS.includes(currentRes) && (
                        <option value="custom">{currentRes} (Custom)</option>
                      )}
                    </select>
                  </div>
                </div>
                <ToggleRow
                  label="Vertical Sync (VSync)"
                  hint="Eliminate screen tearing at the cost of slight input latency"
                  checked={getBool(DOMINION_SEC, "bUseVSync", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bUseVSync", v)}
                />
                <SliderRow
                  label="In-Game FPS Limit"
                  value={getNum(DOMINION_SEC, "GameFrameRateLimit", 120)}
                  min={0}
                  max={240}
                  step={10}
                  format={(v) => (v === 0 ? "Unlimited" : `${v} FPS`)}
                  onChange={(v) => setVal(DOMINION_SEC, "GameFrameRateLimit", v.toFixed(6))}
                />
                <SliderRow
                  label="Menu / Frontend FPS Limit"
                  value={getNum(DOMINION_SEC, "FrontendFrameRateLimit", 60)}
                  min={30}
                  max={144}
                  step={6}
                  format={(v) => `${v} FPS`}
                  onChange={(v) => setVal(DOMINION_SEC, "FrontendFrameRateLimit", v.toFixed(6))}
                />
              </SectionCard>

              <SectionCard title="Rendering, Upscaling & HDR">
                <SelectRow
                  label="Graphics API"
                  value={getVal(DOMINION_SEC, "GraphicsAPI", "0")}
                  onChange={(v) => setVal(DOMINION_SEC, "GraphicsAPI", v)}
                  options={[
                    { value: "0", label: "DirectX 12 (Default)" },
                    { value: "1", label: "DirectX 11" },
                  ]}
                />
                <SelectRow
                  label="Upscaling Mode"
                  value={getVal(DOMINION_SEC, "UpscalingMode", "5")}
                  onChange={(v) => setVal(DOMINION_SEC, "UpscalingMode", v)}
                  options={[
                    { value: "0", label: "Off / Native" },
                    { value: "1", label: "TSR (Unreal)" },
                    { value: "2", label: "AMD FSR" },
                    { value: "3", label: "Intel XeSS" },
                    { value: "4", label: "NVIDIA DLSS" },
                    { value: "5", label: "Auto" },
                  ]}
                />
                <SliderRow
                  label="Display Gamma"
                  value={getNum(DOMINION_SEC, "DisplayGamma", 2.2)}
                  min={1.4}
                  max={3.0}
                  step={0.05}
                  format={(v) => v.toFixed(2)}
                  onChange={(v) => setVal(DOMINION_SEC, "DisplayGamma", v.toFixed(6))}
                />
                <SliderRow
                  label="Sharpening"
                  value={getNum(DOMINION_SEC, "Sharpness", 0.1)}
                  min={0}
                  max={1}
                  step={0.05}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => setVal(DOMINION_SEC, "Sharpness", v.toFixed(6))}
                />
                <ToggleRow
                  label="Bloom"
                  checked={getNum(DOMINION_SEC, "Bloom", 1) > 0}
                  onChange={(v) => setVal(DOMINION_SEC, "Bloom", v ? "1.000000" : "0.000000")}
                />
                <ToggleRow
                  label="Depth of Field"
                  checked={getNum(DOMINION_SEC, "DepthOfField", 1) > 0}
                  onChange={(v) =>
                    setVal(DOMINION_SEC, "DepthOfField", v ? "1.000000" : "0.000000")
                  }
                />
                <ToggleRow
                  label="NVIDIA Reflex / DLSS Low Latency"
                  checked={getBool(DOMINION_SEC, "bDLSSLowLatencyEnabled", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bDLSSLowLatencyEnabled", v)}
                />
                <ToggleRow
                  label="HDR Display Output"
                  checked={getBool(DOMINION_SEC, "bUseHDRDisplayOutput", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bUseHDRDisplayOutput", v)}
                />
                <ToggleRow
                  label="Nanite Virtualized Geometry"
                  checked={getBool(DOMINION_SEC, "bNaniteEnabled", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bNaniteEnabled", v)}
                />
              </SectionCard>
            </div>
          )}

          {/* QUALITY & SCALABILITY */}
          {tab === "quality" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <SectionCard title="Dragonwilds Visual Quality">
                {[
                  ["ViewDistanceQuality", "View Distance"],
                  ["ShadowsQuality", "Shadows"],
                  ["GlobalIlluminationQuality", "Global Illumination"],
                  ["ReflectionsQuality", "Reflections"],
                  ["AntialiasingQuality", "Anti-Aliasing"],
                  ["TextureQuality", "Textures"],
                  ["ModelsQuality", "Models & Meshes"],
                  ["FoliageQuality", "Foliage Density"],
                  ["EffectsQuality", "Visual Effects"],
                  ["PostProcessQuality", "Post Processing"],
                ].map(([key, label]) => (
                  <SelectRow
                    key={key}
                    label={label}
                    value={getVal(DOMINION_SEC, key, "3")}
                    onChange={(v) => setVal(DOMINION_SEC, key, v)}
                    options={QUALITY_LEVELS}
                  />
                ))}
              </SectionCard>

              <SectionCard title="Unreal ScalabilityGroups">
                {[
                  ["sg.ViewDistanceQuality", "sg.ViewDistanceQuality"],
                  ["sg.ShadowQuality", "sg.ShadowQuality"],
                  ["sg.GlobalIlluminationQuality", "sg.GlobalIlluminationQuality"],
                  ["sg.ReflectionQuality", "sg.ReflectionQuality"],
                  ["sg.AntiAliasingQuality", "sg.AntiAliasingQuality"],
                  ["sg.TextureQuality", "sg.TextureQuality"],
                  ["sg.EffectsQuality", "sg.EffectsQuality"],
                  ["sg.FoliageQuality", "sg.FoliageQuality"],
                  ["sg.PostProcessQuality", "sg.PostProcessQuality"],
                  ["sg.ShadingQuality", "sg.ShadingQuality"],
                  ["sg.LandscapeQuality", "sg.LandscapeQuality"],
                ].map(([key, label]) => (
                  <SelectRow
                    key={key}
                    label={label}
                    value={getVal(SCALABILITY_SEC, key, "3")}
                    onChange={(v) => setVal(SCALABILITY_SEC, key, v)}
                    options={SCALABILITY_LEVELS}
                  />
                ))}
              </SectionCard>
            </div>
          )}

          {/* AUDIO */}
          {tab === "audio" && (
            <div className="max-w-2xl">
              <SectionCard title="Volume Channels">
                <SliderRow
                  label="Master Volume"
                  value={getNum(DOMINION_SEC, "PreferredVolumes[0]", 1)}
                  min={0}
                  max={1}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => setVal(DOMINION_SEC, "PreferredVolumes[0]", v.toFixed(6))}
                />
                <SliderRow
                  label="Music Volume"
                  value={getNum(DOMINION_SEC, "PreferredVolumes[1]", 1)}
                  min={0}
                  max={1}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => setVal(DOMINION_SEC, "PreferredVolumes[1]", v.toFixed(6))}
                />
                <SliderRow
                  label="Sound Effects (SFX)"
                  value={getNum(DOMINION_SEC, "PreferredVolumes[2]", 1)}
                  min={0}
                  max={1}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => setVal(DOMINION_SEC, "PreferredVolumes[2]", v.toFixed(6))}
                />
                <SliderRow
                  label="Dialogue & Ambience"
                  value={getNum(DOMINION_SEC, "PreferredVolumes[3]", 1)}
                  min={0}
                  max={1}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => setVal(DOMINION_SEC, "PreferredVolumes[3]", v.toFixed(6))}
                />
              </SectionCard>
            </div>
          )}

          {/* GAMEPLAY & CAMERA */}
          {tab === "gameplay" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <SectionCard title="Gameplay & World Defaults">
                <ToggleRow
                  label="Crossplay Enabled"
                  checked={getBool(DOMINION_SEC, "bCrossplayEnabled", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bCrossplayEnabled", v)}
                />
                <ToggleRow
                  label="Hide Equipped Helmet"
                  checked={getBool(DOMINION_SEC, "bHideHelmet", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bHideHelmet", v)}
                />
                <ToggleRow
                  label="Hide In-Game Chat"
                  checked={getBool(DOMINION_SEC, "bHideChat", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bHideChat", v)}
                />
                <ToggleRow
                  label="Protect Gravestones"
                  checked={getBool(DOMINION_SEC, "bGravestoneProtected", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bGravestoneProtected", v)}
                />
                <ToggleRow
                  label="Chests Private by Default"
                  checked={getBool(DOMINION_SEC, "bChestsPrivateByDefault", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bChestsPrivateByDefault", v)}
                />
                <ToggleRow
                  label="Chests Linked to Crafting by Default"
                  checked={getBool(DOMINION_SEC, "bChestsLinkedByDefault", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bChestsLinkedByDefault", v)}
                />
              </SectionCard>

              <SectionCard title="Camera & Controls">
                <ToggleRow
                  label="Toggle Sprint (Press to Sprint)"
                  checked={getBool(DOMINION_SEC, "bPressToSprint", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bPressToSprint", v)}
                />
                <ToggleRow
                  label="Auto-Run Enabled"
                  checked={getBool(DOMINION_SEC, "bAutoRunEnabled", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bAutoRunEnabled", v)}
                />
                <ToggleRow
                  label="Invert Camera Y-Axis"
                  checked={getBool(DOMINION_SEC, "bInvertY", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bInvertY", v)}
                />
                <ToggleRow
                  label="Invert Camera X-Axis"
                  checked={getBool(DOMINION_SEC, "bInvertX", false)}
                  onChange={(v) => setBool(DOMINION_SEC, "bInvertX", v)}
                />
                <ToggleRow
                  label="Screen Shake"
                  checked={getBool(DOMINION_SEC, "bScreenShakeEnabled", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bScreenShakeEnabled", v)}
                />
                <ToggleRow
                  label="Attack Camera Assist"
                  checked={getBool(DOMINION_SEC, "bAttackCameraEnabled", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bAttackCameraEnabled", v)}
                />
                <ToggleRow
                  label="Controller Vibration"
                  checked={getBool(DOMINION_SEC, "bVibrationEnabled", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bVibrationEnabled", v)}
                />
                <ToggleRow
                  label="Adaptive Triggers"
                  checked={getBool(DOMINION_SEC, "bAdaptiveTriggersEnabled", true)}
                  onChange={(v) => setBool(DOMINION_SEC, "bAdaptiveTriggersEnabled", v)}
                />
                <SliderRow
                  label="Camera Lag Magnitude"
                  value={getNum(DOMINION_SEC, "CameraLagMagnitude", 1)}
                  min={0}
                  max={2}
                  step={0.1}
                  format={(v) => `${v.toFixed(1)}×`}
                  onChange={(v) => setVal(DOMINION_SEC, "CameraLagMagnitude", v.toFixed(6))}
                />
              </SectionCard>
            </div>
          )}

          {/* ACCESSIBILITY & HUD */}
          {tab === "accessibility" && (
            <div className="max-w-2xl">
              <SectionCard title="Accessibility, HUD & Chat Filters">
                <SelectRow
                  label="Font Scale"
                  value={getVal(ACCESSIBILITY_SEC, "FontScale", "Normal")}
                  onChange={(v) => setVal(ACCESSIBILITY_SEC, "FontScale", v)}
                  options={[
                    { value: "Small", label: "Small" },
                    { value: "Normal", label: "Normal" },
                    { value: "Large", label: "Large" },
                  ]}
                />
                <SliderRow
                  label="HUD Scale"
                  value={getNum(ACCESSIBILITY_SEC, "HudScale", 1)}
                  min={0.6}
                  max={1.5}
                  step={0.05}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => setVal(ACCESSIBILITY_SEC, "HudScale", v.toFixed(6))}
                />
                <ToggleRow
                  label="Screen Vignette"
                  checked={getBool(ACCESSIBILITY_SEC, "bEnableVignette", true)}
                  onChange={(v) => setBool(ACCESSIBILITY_SEC, "bEnableVignette", v)}
                />
                <ToggleRow
                  label="Specialised Visual Feedback"
                  checked={getBool(ACCESSIBILITY_SEC, "bEnableSpecialisedFeedback", true)}
                  onChange={(v) => setBool(ACCESSIBILITY_SEC, "bEnableSpecialisedFeedback", v)}
                />
                <ToggleRow
                  label="Profanity Filter"
                  checked={getBool(ACCESSIBILITY_SEC, "bEnableProfanityFilter", true)}
                  onChange={(v) => setBool(ACCESSIBILITY_SEC, "bEnableProfanityFilter", v)}
                />
                <ToggleRow
                  label="Filter Usernames"
                  checked={getBool(ACCESSIBILITY_SEC, "bFilterUsernames", true)}
                  onChange={(v) => setBool(ACCESSIBILITY_SEC, "bFilterUsernames", v)}
                />
                <ToggleRow
                  label="Filter Server Names"
                  checked={getBool(ACCESSIBILITY_SEC, "bFilterServerNames", true)}
                  onChange={(v) => setBool(ACCESSIBILITY_SEC, "bFilterServerNames", v)}
                />
              </SectionCard>
            </div>
          )}

          {/* RAW INI & ENGINE.INI */}
          {tab === "ini" && (
            <div className="space-y-4">
              <SectionCard title={`All GameUserSettings.ini Keys (${allEntriesMerged.length})`}>
                <div className="pb-2">
                  <input
                    type="text"
                    value={iniFilter}
                    onChange={(e) => setIniFilter(e.target.value)}
                    placeholder="Filter by section, key, or value…"
                    className="w-full bg-zinc-950/80 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                  />
                </div>
                <div className="max-h-[340px] overflow-y-auto divide-y divide-white/[0.05] pr-1">
                  {allEntriesMerged.map((item) => (
                    <div
                      key={`${item.section}::${item.key}`}
                      className="py-1.5 grid grid-cols-12 gap-2 items-center text-xs"
                    >
                      <span
                        className="col-span-4 truncate text-zinc-500 font-mono text-[11px]"
                        title={item.section}
                      >
                        [{item.section}]
                      </span>
                      <span
                        className="col-span-4 truncate text-zinc-200 font-mono text-[11px]"
                        title={item.key}
                      >
                        {item.key}
                      </span>
                      <input
                        type="text"
                        value={item.value}
                        onChange={(e) => setVal(item.section, item.key, e.target.value)}
                        className="col-span-4 bg-zinc-950/70 border border-white/10 rounded px-2 py-1 text-[11px] font-mono text-amber-200 focus:border-amber-400/60 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              </SectionCard>

              <SectionCard title="Engine.ini (Advanced Overrides)">
                <p className="text-[11px] text-zinc-400 mb-2">
                  Saved to <code className="text-zinc-300">{snapshot?.engineIniPath}</code>. Automatic <code>.sync-original.bak</code> backup is created before first edit.
                </p>
                <textarea
                  value={engineDraft ?? snapshot?.engineIniText ?? ""}
                  onChange={(e) => setEngineDraft(e.target.value)}
                  rows={10}
                  spellCheck={false}
                  className="w-full bg-zinc-950/85 border border-white/10 rounded-lg p-3 text-[11.5px] font-mono text-zinc-200 focus:border-amber-400/50 focus:outline-none"
                />
              </SectionCard>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-white/[0.08] bg-[#101219]/85 p-4 space-y-1">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400 pb-2">
        {title}
      </h2>
      {children}
    </section>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-t border-white/[0.05] first-of-type:border-t-0">
      <div className="min-w-0">
        <div className="text-xs font-medium text-zinc-200">{label}</div>
        {hint && <div className="text-[11px] text-zinc-500">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${
          checked
            ? "bg-amber-400/90 border-amber-300"
            : "bg-white/10 border-white/15"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-zinc-950 shadow transform transition-transform ${
            checked ? "translate-x-4" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

function SelectRow({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (next: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-t border-white/[0.05] first-of-type:border-t-0">
      <span className="text-xs font-medium text-zinc-200">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-zinc-950/80 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none"
      >
        {!options.some((o) => o.value === value) && value && (
          <option value={value}>{value}</option>
        )}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="py-2 border-t border-white/[0.05] first-of-type:border-t-0 space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-zinc-200">{label}</span>
        <span className="font-mono text-amber-300 text-[11px]">{format(value)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-amber-400 cursor-pointer"
      />
    </div>
  );
}
