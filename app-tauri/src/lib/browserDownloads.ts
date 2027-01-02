import type { NexusModCard, NexusModFile } from "../types";

export function projects(card: NexusModCard) {
  const cf = card.modId < 0 ? -card.modId : card.curseforgeModId;
  return [...(card.modId > 0 ? [card.modId] : []), ...(cf && cf > 0 ? [-cf] : [])];
}

export function planDownloads(project: number, files: NexusModFile[]) {
  const unique = new Map<number, NexusModFile>();
  for (const f of files) {
    if (Number.isSafeInteger(f.fileId) && f.fileId > 0 &&
        !/^(archived|removed|deleted|old[_ ]?versions?)$/i.test(f.categoryName))
      unique.set(f.fileId, f);
  }
  const available = [...unique.values()];
  const mains = available.filter(f => project < 0 ? f.primary : /^main$/i.test(f.categoryName));
  const marked = mains.filter(f => f.primary);
  const primary = marked.length === 1 ? marked[0] : mains.length === 1 ? mains[0] : undefined;
  const direct = (file:NexusModFile) => project > 0 || !!file.description;
  const extras = available.filter(f => !mains.includes(f));
  return {mains, extras, direct, primary, quick: primary && direct(primary) && available.length === 1 ? primary : undefined};
}
