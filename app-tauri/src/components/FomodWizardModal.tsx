import { useEffect, useMemo, useState } from "react";
import { X, ChevronLeft, ChevronRight, Check, Layers } from "lucide-react";
import type {
  ArchiveInspection,
  FomodPlugin,
  FomodSelection,
} from "../types";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../lib/tauri";
import { InstallModModal, type InstallModModalProps } from "./InstallModModal";
import { RichDescription } from "./RichDescription";
import { TopModalDialog } from "./TopModalDialog";

export function FomodWizardModal({
  deployTo, dedicated, platform, direct, update, preferred, host,
  inspection,
  activeProfileId,
  onCancel,
  onInstall,
}: InstallModModalProps) {
  const fomod = inspection.fomod!;
  const [stepIdx, setStepIdx] = useState(0);
  const [hoveredPlugin, setHoveredPlugin] = useState<FomodPlugin | null>(null);
  const [resolved, setResolved]=useState<{report:ArchiveInspection; selection:FomodSelection}>();
  const [installing, setInstalling] = useState(false);
  const [error,setError]=useState("");

  // Initialize sensible defaults per FOMOD group rules
  const [selected, setSelected] = useState<Record<number, Record<number, number[]>>>(
    () => {
      const init: Record<number, Record<number, number[]>> = {};
      fomod.steps.forEach((step, sIdx) => {
        init[sIdx] = {};
        step.groups.forEach((group, gIdx) => {
          const gt = group.groupType.toLowerCase();
          if (gt === "selectall") {
            init[sIdx][gIdx] = group.plugins.map((_, i) => i);
          } else if (gt === "selectexactlyone" || gt === "selectatleastone") {
            const recIdx = group.plugins.findIndex(
              (p) =>
                p.defaultType.toLowerCase() === "recommended" ||
                p.defaultType.toLowerCase() === "required"
            );
            init[sIdx][gIdx] = group.plugins.length > 0 ? [recIdx >= 0 ? recIdx : 0] : [];
          } else {
            const recs = group.plugins
              .map((p, i) =>
                p.defaultType.toLowerCase() === "recommended" ||
                p.defaultType.toLowerCase() === "required"
                  ? i
                  : -1
              )
              .filter((i) => i >= 0);
            init[sIdx][gIdx] = recs;
          }
        });
      });
      return init;
    }
  );

  // Compute currently active flags up to stepIdx for step visibility
  const visibleStepIndices = useMemo(() => {
    const flags: Record<string, string> = {};
    const visible: number[] = [];
    fomod.steps.forEach((step, sIdx) => {
      const isVis =
        step.visibleFlags.length === 0 ||
        (step.visibleOperator.toLowerCase() === "or"
          ? step.visibleFlags.some(
              (d) => (flags[d.flag] ?? "").toLowerCase() === d.value.toLowerCase()
            )
          : step.visibleFlags.every(
              (d) => (flags[d.flag] ?? "").toLowerCase() === d.value.toLowerCase()
            ));
      if (isVis) {
        visible.push(sIdx);
        step.groups.forEach((g, gIdx) => {
          const chosen = selected[sIdx]?.[gIdx] ?? [];
          chosen.forEach((pIdx) => {
            g.plugins[pIdx]?.conditionFlags.forEach((cf) => {
              flags[cf.name] = cf.value;
            });
          });
        });
      }
    });
    return visible;
  }, [fomod.steps, selected]);

  const currentRealStepIdx = visibleStepIndices[stepIdx] ?? 0;
  const currentStep = fomod.steps[currentRealStepIdx];
  const isLastStep = stepIdx >= Math.max(visibleStepIndices.length - 1, 0);

  function togglePlugin(gIdx: number, pIdx: number, groupType: string) {
    const gt = groupType.toLowerCase();
    setSelected((prev) => {
      const stepMap = { ...(prev[currentRealStepIdx] ?? {}) };
      const cur = stepMap[gIdx] ?? [];
      if (gt === "selectexactlyone") {
        stepMap[gIdx] = [pIdx];
      } else if (gt === "selectatmostone") {
        stepMap[gIdx] = cur.includes(pIdx) ? [] : [pIdx];
      } else if (gt === "selectall") {
        stepMap[gIdx] = currentStep.groups[gIdx].plugins.map((_, i) => i);
      } else {
        const next = cur.includes(pIdx)
          ? cur.filter((x) => x !== pIdx)
          : [...cur, pIdx];
        if (gt === "selectatleastone" && next.length === 0) {
          return prev;
        }
        stepMap[gIdx] = next;
      }
      return { ...prev, [currentRealStepIdx]: stepMap };
    });
  }

  async function handleFinish() {
    setError(""); setInstalling(true);
    try {
      const selection={selected};
      const report=await invoke<ArchiveInspection>("resolve_fomod_selection",{report:inspection,selection});
      setResolved({report,selection});
    } catch(e) {setError(String(e))} finally {setInstalling(false)}
  }

  useEffect(() => {
    if (resolved) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !installing) {
        e.preventDefault();
        onCancel();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [resolved, installing, onCancel]);

  if(resolved){
    const discard=()=>api.cancelModInspection(resolved.report.tempExtractDir).catch(()=>{});
    return <InstallModModal host={host} preferred={preferred} update={update} inspection={{...resolved.report,downloadSource:inspection.downloadSource}} activeProfileId={activeProfileId}
      direct={direct} deployTo={deployTo} dedicated={dedicated} platform={platform}
      onBack={()=>{void discard();setResolved(undefined)}}
      onCancel={()=>{void discard();onCancel()}}
      onInstall={async(req,target,deploy)=>{
        await onInstall({...req,fomodSelection:resolved.selection},target,deploy);
        await api.cancelModInspection(inspection.tempExtractDir).catch(()=>{});
      }}/>;
  }

  return (
    <TopModalDialog
      ariaLabel={`FOMOD Installer — ${fomod.moduleName || inspection.suggestedName}`}
      onClose={onCancel}
      busy={installing}
      dismissOnBackdrop={false}
      widthClass="w-[min(56rem,94vw)]"
    >
      <div className="w-full h-[82vh] rounded-2xl border border-zinc-700 bg-zinc-900 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-zinc-100">
                FOMOD Installer — {fomod.moduleName || inspection.suggestedName}
              </h2>
              <p className="text-xs text-zinc-400">
                Step {Math.min(stepIdx + 1, Math.max(visibleStepIndices.length, 1))} of{" "}
                {Math.max(visibleStepIndices.length, 1)}
                {currentStep ? ` • ${currentStep.name}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close FOMOD installer"
            onClick={onCancel}
            disabled={installing}
            className="text-zinc-400 hover:text-zinc-200 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 grid grid-cols-12 min-h-0">
          {/* Left: Option Groups */}
          <div className="col-span-7 border-r border-zinc-800 p-5 overflow-y-auto space-y-5">
            {currentStep ? (
              currentStep.groups.map((group, gIdx) => {
                const chosen = selected[currentRealStepIdx]?.[gIdx] ?? [];
                const isRadio =
                  group.groupType.toLowerCase() === "selectexactlyone" ||
                  group.groupType.toLowerCase() === "selectatmostone";
                return (
                  <div key={gIdx} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-zinc-200">
                        {group.name}
                      </h3>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-zinc-800 text-zinc-400">
                        {group.groupType}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {group.plugins.map((plugin, pIdx) => {
                        const checked = chosen.includes(pIdx);
                        return (
                          <label
                            key={pIdx}
                            onMouseEnter={() => setHoveredPlugin(plugin)}
                            className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${
                              checked
                                ? "border-amber-500/60 bg-amber-500/10 text-zinc-100"
                                : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                            }`}
                          >
                            <input
                              type={isRadio ? "radio" : "checkbox"}
                              name={`step-${currentRealStepIdx}-group-${gIdx}`}
                              checked={checked}
                              onChange={() =>
                                togglePlugin(gIdx, pIdx, group.groupType)
                              }
                              className="accent-amber-500"
                            />
                            <span className="text-sm flex-1">{plugin.name}</span>
                            {plugin.defaultType.toLowerCase() === "recommended" && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                Recommended
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="text-sm text-zinc-400">
                This FOMOD only specifies required files and is ready to install.
              </div>
            )}
          </div>

          {/* Right: Description & Preview Image */}
          <div className="col-span-5 p-5 overflow-y-auto bg-zinc-950/40 flex flex-col gap-4">
            {hoveredPlugin ? (
              <>
                {hoveredPlugin.imageDataUri && (
                  <img
                    src={hoveredPlugin.imageDataUri}
                    alt={hoveredPlugin.name}
                    className="w-full max-h-52 object-contain rounded-lg border border-zinc-800 bg-black"
                  />
                )}
                <div>
                  <h4 className="text-sm font-semibold text-amber-300">
                    {hoveredPlugin.name}
                  </h4>
                  <div className="mt-2">
                    <RichDescription
                      compact
                      text={hoveredPlugin.description}
                      emptyFallback={
                        <p className="text-xs text-zinc-400">
                          No description provided by mod author.
                        </p>
                      }
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="text-xs text-zinc-500 m-auto text-center">
                Hover an option on the left to see its description and preview image.
              </div>
            )}

            <p className="mt-auto pt-4 border-t border-zinc-800 text-xs text-zinc-400">Sync will detect the installation type from your selected files.</p>
          </div>
        </div>

        {error&&<p role="alert" className="px-5 py-2 text-xs text-rose-300 break-words">{error}</p>}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-900 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setStepIdx((s) => Math.max(0, s - 1))}
            disabled={stepIdx === 0 || installing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            <ChevronLeft className="w-4 h-4" /> Back
          </button>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onCancel}
              disabled={installing}
              className="px-3.5 py-2 rounded-lg text-sm text-zinc-400 hover:text-zinc-200"
            >
              Cancel
            </button>
            {isLastStep ? (
              <button
                type="button"
                onClick={handleFinish}
                disabled={installing}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950 disabled:opacity-50"
              >
                <Check className="w-4 h-4" />
                {installing ? "Checking files…" : "Review install"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setStepIdx((s) => s + 1)}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </TopModalDialog>
  );
}
