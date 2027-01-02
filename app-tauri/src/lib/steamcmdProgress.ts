export type SteamcmdStepNumber = 1 | 2 | 3 | 4 | 5;

export interface SteamcmdStepDef {
  step: SteamcmdStepNumber;
  shortLabel: string;
}

export const STEAMCMD_STEPS: readonly SteamcmdStepDef[] = [
  { step: 1, shortLabel: "SteamCMD" },
  { step: 2, shortLabel: "Steam Login" },
  { step: 3, shortLabel: "Download" },
  { step: 4, shortLabel: "Verify" },
  { step: 5, shortLabel: "Ready" },
];

export interface SteamcmdTelemetry {
  step: SteamcmdStepNumber;
  phaseLabel: string;
  detail: string;
  percent?: number;
  bytesTransferred?: number;
  bytesTotal?: number;
  bytesLabel?: string;
  hasError: boolean;
  isComplete: boolean;
}

export type ConsoleLineTone = "sync" | "success" | "error" | "progress" | "muted" | "default";

export function formatSteamBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function classifyConsoleLine(line: string): ConsoleLineTone {
  const lower = line.toLowerCase();
  if (
    lower.includes("error!") ||
    lower.includes("setup stopped") ||
    lower.includes("exited with code") ||
    lower.includes("failed") ||
    lower.includes("denied") ||
    lower.includes("timed out")
  ) {
    return "error";
  }
  if (
    lower.includes("success!") ||
    lower.includes("already up to date") ||
    lower.includes("is ready.") ||
    lower.includes("passed executable, pak & manifest verification")
  ) {
    return "success";
  }
  if (line.trimStart().startsWith("[Sync]")) {
    return "sync";
  }
  if (lower.includes("update state (") || lower.includes("progress:")) {
    return "progress";
  }
  if (lower.startsWith("redirecting stderr") || lower.startsWith("ilocalize")) {
    return "muted";
  }
  return "default";
}

export function parseSteamcmdTelemetry(lines: string[]): SteamcmdTelemetry {
  let step: SteamcmdStepNumber = 1;
  let phaseLabel = "Preparing SteamCMD";
  let detail = "Checking SteamCMD runtime and staging folder…";
  let percent: number | undefined;
  let bytesTransferred: number | undefined;
  let bytesTotal: number | undefined;
  let hasError = false;
  let isComplete = false;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const lower = line.toLowerCase();

    if (
      lower.includes("step 1/5") ||
      lower.includes("downloading steamcmd") ||
      lower.includes("steamcmd extracted") ||
      lower.includes("checking for available updates")
    ) {
      step = Math.max(step, 1) as SteamcmdStepNumber;
      phaseLabel = "Preparing SteamCMD";
      detail = line.replace(/^\[Sync\]\s*(Step \d\/5:\s*)?/i, "");
    }

    if (
      lower.includes("step 2/5") ||
      lower.includes("loading steam api") ||
      lower.includes("logging in user") ||
      lower.includes("connecting anonymously")
    ) {
      step = Math.max(step, 2) as SteamcmdStepNumber;
      phaseLabel = "Connecting to Steam";
      detail = line.startsWith("[Sync]")
        ? line.replace(/^\[Sync\]\s*(Step \d\/5:\s*)?/i, "")
        : "Connecting anonymously to Steam servers (no Steam login required)…";
    }

    if (
      lower.includes("step 3/5") ||
      lower.includes("update state (0x3)") ||
      lower.includes("update state (0x11)") ||
      lower.includes("update state (0x61)") ||
      lower.includes("reconfiguring") ||
      lower.includes("preallocating") ||
      lower.includes("downloading, progress:")
    ) {
      step = Math.max(step, 3) as SteamcmdStepNumber;
      phaseLabel = lower.includes("prealloc")
        ? "Pre-allocating Disk Space"
        : lower.includes("reconfig")
          ? "Requesting Server Manifest"
          : "Downloading Dedicated Server";
      if (line.startsWith("[Sync]")) {
        detail = line.replace(/^\[Sync\]\s*(Step \d\/5:\s*)?/i, "");
      }
    }

    if (
      lower.includes("step 4/5") ||
      lower.includes("update state (0x5)") ||
      lower.includes("update state (0x81)") ||
      lower.includes("verifying update") ||
      lower.includes("committing")
    ) {
      step = Math.max(step, 4) as SteamcmdStepNumber;
      phaseLabel = lower.includes("commit") ? "Writing Server Files" : "Verifying Server Files";
      if (line.startsWith("[Sync]")) {
        detail = line.replace(/^\[Sync\]\s*(Step \d\/5:\s*)?/i, "");
      }
    }

    if (
      lower.includes("step 5/5") ||
      (lower.includes("4019830") && (lower.includes("success!") || lower.includes("already up to date"))) ||
      lower.includes("is ready.")
    ) {
      step = 5;
      phaseLabel = lower.includes("is ready.") ? "Server Ready" : "Applying & Finalizing";
      detail = line.startsWith("[Sync]")
        ? line.replace(/^\[Sync\]\s*(Step \d\/5:\s*)?/i, "")
        : "SteamCMD completed! Verifying server files and finalizing…";
      if (lower.includes("is ready.")) {
        isComplete = true;
        percent = 100;
      }
    }

    if (lower.includes("still working:")) {
      detail = line.replace(/^\[Sync\]\s*/i, "");
    }

    const pctMatch = /progress:\s*([\d.]+)/i.exec(line) ?? /—\s*([\d.]+)%/i.exec(line);
    if (pctMatch) {
      const val = Number(pctMatch[1]);
      if (Number.isFinite(val)) {
        percent = Math.min(100, Math.max(0, val));
      }
    }

    const rawBytesMatch = /\(\s*(\d+)\s*\/\s*(\d+)\s*\)/.exec(line);
    if (rawBytesMatch) {
      const a = Number(rawBytesMatch[1]);
      const b = Number(rawBytesMatch[2]);
      if (Number.isFinite(a) && Number.isFinite(b) && b > 0) {
        bytesTransferred = a;
        bytesTotal = b;
      }
    }

    if (classifyConsoleLine(line) === "error") {
      hasError = true;
      detail = line.replace(/^\[Sync\]\s*/i, "");
    }
  }

  const bytesLabel =
    bytesTransferred !== undefined && bytesTotal !== undefined && bytesTotal > 0
      ? `${formatSteamBytes(bytesTransferred)} / ${formatSteamBytes(bytesTotal)}`
      : undefined;

  if (step === 3 && percent !== undefined && !detail.includes("%")) {
    detail = `Downloading RuneScape: Dragonwilds Dedicated Server (AppID 4019830) — ${percent.toFixed(1)}%${bytesLabel ? ` (${bytesLabel})` : ""}`;
  } else if (step === 4 && percent !== undefined && !detail.includes("%")) {
    detail = `${phaseLabel} — ${percent.toFixed(1)}%${bytesLabel ? ` (${bytesLabel})` : ""}`;
  }

  return {
    step,
    phaseLabel,
    detail,
    percent,
    bytesTransferred,
    bytesTotal,
    bytesLabel,
    hasError,
    isComplete,
  };
}
