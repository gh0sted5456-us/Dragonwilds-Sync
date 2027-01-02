import type { ArchiveInspection, ModRecord, ModSource, NexusModFile } from "../types";

export interface ProjectFiles { files: NexusModFile[]; url: string }
export interface ModUpdate {
  installed: ModRecord;
  project: number;
  file: NexusModFile;
  url: string;
}

/**
 * Formats an ISO-8601 timestamp or Unix epoch seconds string into a concise local date/time.
 */
export function formatModTimestamp(raw?: string | number | null): string {
  if (raw == null) return "";
  const ms =
    typeof raw === "number"
      ? raw > 1e12 ? raw : raw * 1000
      : /^\d{9,13}$/.test(raw.trim())
        ? (raw.trim().length > 10 ? Number(raw.trim()) : Number(raw.trim()) * 1000)
        : Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Returns a human-friendly delta between installed date/time and available update date/time
 * (e.g. "3 days newer", "5 hours newer", or "Same day").
 */
export function formatUpdateTimeDelta(
  installedRaw?: string | number | null,
  availableRaw?: string | number | null
): string {
  const toMs = (raw?: string | number | null) => {
    if (raw == null) return NaN;
    if (typeof raw === "number") return raw > 1e12 ? raw : raw * 1000;
    const s = raw.trim();
    if (!s) return NaN;
    if (/^\d{9,13}$/.test(s)) return s.length > 10 ? Number(s) : Number(s) * 1000;
    return Date.parse(s);
  };
  const a = toMs(installedRaw);
  const b = toMs(availableRaw);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "";
  const diffMin = Math.round((b - a) / 60_000);
  if (Math.abs(diffMin) < 5) return "Same time";
  const absMin = Math.abs(diffMin);
  const suffix = diffMin > 0 ? "newer" : "older";
  if (absMin < 60) return `${absMin}m ${suffix}`;
  const hrs = Math.round(absMin / 60);
  if (hrs < 48) return `${hrs}h ${suffix}`;
  const days = Math.round(absMin / 1440);
  if (days < 60) return `${days}d ${suffix}`;
  const months = Math.round(days / 30);
  return `${months}mo ${suffix}`;
}

function parseSemver(v: string): { nums: number[]; pre: string[] } | undefined {
  const trimmed = v.trim();
  // Pure hyphen-separated numeric versions (e.g. Nexus archive suffix "1-10" or "1-2-0")
  const dash = /^v?(\d+(?:-\d+)+)$/i.exec(trimmed);
  if (dash) {
    return { nums: dash[1].split("-").map(Number), pre: [] };
  }
  const m = /^v?(\d+(?:[._]\d+)*)(?:-([0-9a-z.-]+))?$/i.exec(trimmed);
  if (!m) return undefined;
  const nums = m[1].split(/[._]/).map(Number);
  const pre = m[2]
    ? m[2]
        .toLowerCase()
        .split(/[.-]+/)
        .filter(Boolean)
    : [];
  return { nums, pre };
}

function numbers(v: string) {
  return parseSemver(v)?.nums;
}

export function compare(a: string, b: string) {
  const pa = parseSemver(a),
    pb = parseSemver(b);
  if (!pa || !pb) return undefined;
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff) return diff;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  // Final release (no prerelease) is higher than alpha/beta/rc/dev of the same core version
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const xa = pa.pre[i],
      xb = pb.pre[i];
    if (xa === xb) continue;
    if (xa === undefined) return -1;
    if (xb === undefined) return 1;
    const na = /^\d+$/.test(xa) ? Number(xa) : NaN;
    const nb = /^\d+$/.test(xb) ? Number(xb) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else {
      return xa < xb ? -1 : 1;
    }
  }
  return 0;
}

function extractInlineVersion(text: string): string | undefined {
  const m = /\bv?(\d+(?:\.\d+)+(?:-[0-9a-z.-]+)?)\b/i.exec(text);
  return m?.[1];
}

// Match a release family, not every file attached to the same project.
// Keep edition, role and platform words, including those in parentheses.
export function family(name: string, version: string) {
  const clean=name.toLowerCase().replace(/\.(zip|rar|7z)$/i,"")
    .replace(/-\d+-[\da-z._-]+-\d{9,}$/i,"")
    .replace(/\bv?\d+(?:[._-]\d+)+(?:[-.]?(?:beta|alpha|rc)\d*)?\b/gi," ");
  return clean.split(/[\s_()-]+/).filter(w=>w!==version.toLowerCase() && w!=="v"+version.toLowerCase())
    .join("").replace(/[^a-z0-9]/g,"");
}

function otherVariant(m: ModRecord, f: NexusModFile) {
  const text=(m.name+" "+(m.archiveName??"")+" "+m.tags.join(" ")).toLowerCase().replace(/[\s_-]/g,"");
  const next=(f.name+" "+f.fileName).toLowerCase().replace(/[\s_-]/g,"");
  return (/gamepass|wingdk|xbox/.test(text)&&/win64|steam|epic/.test(next))
    || (/win64|steam|epic/.test(text)&&/gamepass|wingdk|xbox/.test(next))
    || (text.includes("server")&&next.includes("client")) || (text.includes("client")&&next.includes("server"));
}

export function findUpdate(m: ModRecord, source: ModSource & { fileName?: string }, catalog: ProjectFiles): ModUpdate | undefined {
  const {project}=source;
  const cf=project<0;
  const archive=m.archiveName?.toLowerCase();
  const old=catalog.files.find(f=>source.file ? f.fileId===source.file : !!archive&&f.fileName.toLowerCase()===archive);
  const id=source.file ?? old?.fileId;
  // Archives installed through a browser often have only the project ID.
  // Nexus appends its version and a timestamp to the original filename.
  const suffix=project>0 && archive?.split("-"+project+"-")[1]?.match(/^(\d+(?:-\d+)*)-\d{9,}\.(zip|7z|rar)$/)?.[1];
  const current=old?.version || (suffix ? suffix.replaceAll("-", ".") : m.version);
  const expected=[
    ...(old ? [old.name, old.fileName] : []),
    ...(source.fileName ? [source.fileName] : []),
    ...(!old ? [m.name, m.folderName, m.archiveName ?? ""] : []),
  ].map(n=>family(n,current)).filter(Boolean);
  const active=catalog.files.filter(f=>f.fileId>0 && !otherVariant(m,f) &&
    (cf ? f.categoryName==="CURSEFORGE" : /^(MAIN|OPTIONAL|UPDATE|MISCELLANEOUS)$/i.test(f.categoryName)));
  const matching=active.filter(f=>expected.includes(family(f.name,f.version)) || expected.includes(family(f.fileName,f.version)));
  // If the provider renamed the main file, it must still be unambiguous.
  const main=active.filter(f=>/^main$/i.test(f.categoryName));
  const pool=matching.length ? matching :
    !cf && !old && main.length===1 && active.length===1 &&
    !/optional|patch|server|client|steam|epic|win64|game.?pass|wingdk|xbox/i.test(main[0].name) ? main : [];
  const candidates=pool.filter(f=>{
    if (id && f.fileId<=id) return false;
    // Never notify when the installed mod already has a strictly higher version than the candidate.
    const candidateVer = cf
      ? extractInlineVersion(f.name) || extractInlineVersion(f.fileName) || f.version
      : f.version;
    const vsInstalled = compare(candidateVer, m.version);
    if (vsInstalled !== undefined && vsInstalled < 0) return false;
    if (cf) {
      if (vsInstalled !== undefined && vsInstalled === 0 && !id) return false;
      return !!id || (/^\d{4}-\d\d-\d\d$/.test(current) && f.version>current);
    }
    if(/\b(?:alpha|beta|preview|rc\d*|dev)\b/i.test(f.name) && !/\b(?:alpha|beta|preview|rc\d*|dev)\b/i.test(old?.name??m.name))return false;
    const change=compare(f.version,current);
    if (change!==undefined) return change>0;
    // Non-numeric versions need a known previous upload in the same family.
    return !!id && f.version!==current && !/alpha|beta|preview|\brc|\bdev/i.test(f.version);
  }).sort((a,b)=>(compare(b.version,a.version) || b.fileId-a.fileId));
  const file=candidates[0];
  if (!file) return;
  const url=catalog.url.replace(/\/$/,"")+(cf?"/download/"+file.fileId:"?tab=files&file_id="+file.fileId);
  return {installed:m,project,file,url};
}

export function archiveSource(report: ArchiveInspection): ModSource | undefined {
  if(report.downloadSource) return report.downloadSource;
  const marker=report.identity;
  if(marker?.provider && marker.projectId) {
    return {project:marker.provider==="curseforge"?-marker.projectId:marker.projectId,file:marker.fileId??null};
  }
  if(report.nexusModId) return {project:report.nexusModId,file:report.nexusFileId};
}


// Inventory is fetched again for each payload, including a resolved FOMOD.
export type UpdateCandidate = {
  id:string; folder:string; name:string; version?:string|null; installedAt?:string|null;
  identity?:ArchiveInspection["identity"]; project?:number|null; master?:boolean;
  linked?:boolean; protected?:boolean; leftovers?:boolean; enabled?:boolean|null; lane?:string;
};

export type BundlePeer = {
  lane: string;
  name: string;
  folderName: string;
  path: string;
};

export type ServerMod = {
  managedId?:string;managedProfile?:string;master?:boolean;stagedOnly?:boolean;
  name:string;path:string;lane:string;version?:string|null;enabled:boolean|null;page?:string;
  protected?:boolean;linked?:boolean;managedLink?:boolean;leftovers?:boolean;
  project?:number|null;identity?:ArchiveInspection["identity"];
  installedAt?:string|null;
  archivedVersion?:{version?:string|null;archivedAt?:string|null;restoredAt?:string|null}|null;
  bundleId?:string|null;bundleName?:string|null;bundlePeers?:BundlePeer[];
};

export function serverCandidates(rows:ServerMod[],lane:ArchiveInspection["suggestedLane"]):UpdateCandidate[] {
  return rows.filter(m=>!m.stagedOnly && lane===(m.lane==="UE4SS"?"ue4ss_mod":m.lane==="RuneSchema"?"runeschema_mod":"vanilla_pak"))
    .map(m=>({...m,id:m.path,folder:m.path.split(/[\\/]/).pop()!,linked:!!m.linked&&!m.managedLink}));
}

function pakKey(value:string) {
  return value.toLowerCase().replace(/^\d{3}_/,"").replace(/\.pak(?:\.disabled)?$/,"").replace(/_p$/,"");
}

function declaredModId(marker?: { modId?: string | null; sourceKind?: string | null } | null): string | null {
  if (!marker?.modId) return null;
  if (marker.sourceKind === "inferred") return null;
  return marker.modId.toLowerCase();
}

export function matchCandidates(report:ArchiveInspection, rows:UpdateCandidate[], requested?:string) {
  const folder=report.suggestedFolderName.toLowerCase();
  const id=declaredModId(report.identity);
  const project=archiveSource(report)?.project;
  const files=report.detectedFilesPreview.map(p=>p.split(/[\\/]/).pop()!.toLowerCase());
  const paks=files.filter(f=>f.endsWith(".pak"));
  return rows.flatMap(row=>{
    const key=row.folder.toLowerCase();
    const marker=row.identity;
    const rowDeclaredId=declaredModId(marker);
    const sameId=!!id && !!rowDeclaredId && id===rowDeclaredId;
    const other=row.project ?? (marker?.provider && marker.projectId && (marker.provider==="curseforge"?-marker.projectId:marker.projectId));
    const sameFile=report.suggestedLane==="vanilla_pak" && !row.installedAt
      ? paks.length===1 && pakKey(paks[0])===pakKey(key)
      : key===folder || (!row.installedAt && report.suggestedLane==="runeschema_mod" && files.length===1 && files[0]===key);
    const explicit=row.id===requested;
    const idDiffers=Boolean(id && rowDeclaredId && !sameId);
    const projectDiffers=Boolean(project && other && project!==other);
    const conflict=idDiffers || projectDiffers;
    const blocked=row.linked?"Manage this linked copy in its source profile.":
      row.protected?"Use Game setup to update bundled UE4SS files.":
      conflict?"The mod ID or online project differs. Confirm replacement below to rename and overwrite, or choose another archive.":"";
    const overridable=!row.linked && !row.protected && conflict;
    const mismatchDetail=idDiffers
      ? `ID changed: ${marker?.modId} → ${report.identity?.modId}`
      : projectDiffers
        ? `Online project differs (${other} → ${project})`
        : "";
    if(blocked && !sameFile && !explicit)return [];
    const exact=sameId || sameFile;
    const idLabel = report.identity?.sourceKind === "sync_manifest"
      ? "Same Sync manifest"
      : report.identity?.sourceKind === "mod_json"
        ? "Same mod.json ID"
        : "Same ID.txt";
    const reason=row.leftovers?"Remaining files":sameId?idLabel:sameFile?"Same folder or file":
      explicit?"Selected manually":project && project===other?"Same project":
      family(row.folder,"")===family(folder,"")?"Similar name":"";
    return reason?[{...row,exact,reason,blocked,overridable,mismatchDetail}]:[];
  });
}

// A normal archive drop or the in-app browser can complete the same update.
// Never bind an unrelated download just because an update button was clicked.
export function matchArchive(report: ArchiveInspection, updates: ModUpdate[], requestedId?: string) {
  const source=archiveSource(report);
  const archive=report.archiveName.toLowerCase();
  const matches=updates.filter(u=>{
    if(source && source.project!==u.project) return false;
    if(source?.file) return source.file===u.file.fileId;
    if(archive && archive===u.file.fileName.toLowerCase())return true;
    if(source?.project!==u.project) return false;
    if(requestedId!==u.installed.id && family(archive,u.file.version)!==family(u.file.name,u.file.version)) return false;
    const version=numbers(u.file.version)?.join(".");
    const suffix=archive.split("-"+u.project+"-")[1]?.replace(/-\d{9,}\.(zip|7z|rar)$/i,"");
    return !!version && (compare(suffix??"",version)===0 ||
      (report.identity?.version && compare(report.identity.version,version)===0));
  });
  return matches.find(m=>m.installed.id===requestedId) ?? (matches.length===1?matches[0]:undefined);
}
