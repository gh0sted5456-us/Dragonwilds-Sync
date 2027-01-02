import {useEffect,useRef,useState,useSyncExternalStore} from "react";
import {createPortal} from "react-dom";
import {Bell,BellOff,Bug,Check,CheckCheck,CheckCircle2,Copy,EyeOff,Heart,RotateCcw,Settings2,Wrench,X,ArrowUpCircle,Newspaper,Info,TriangleAlert,Fingerprint,ChevronRight,RefreshCw,ArrowDownToLine,MessageSquare,ExternalLink,Activity,Box,Youtube} from "lucide-react";
import {api} from "../lib/tauri";
import {openLink} from "../lib/providerLinks";
import {ProviderBadge} from "./ProviderBadge";
import {checkForLauncherUpdate,getLauncherUpdateError,openLauncherUpdate,useLauncherUpdateState} from "./LauncherUpdate";
import {markBoardRead,unfollowModBoard,updateBoardSnapshot,useFollowedBoards} from "../lib/modBoards";
import {
  acknowledgeBug,
  acknowledgeBugs,
  getAcknowledgedBugsSnapshot,
  groupBugsByMod,
  hasNewActivitySinceAck,
  isBugAcknowledged,
  unacknowledgeBug,
  useAcknowledgedBugs,
} from "../lib/bugTriage";
import {formatPollAge,pollAllSources,registerPollHandler,runPollChannel,updatePollChannel,usePollChannels,type PollChannelId} from "../lib/unifiedPoller";
import type {AuthorNexusModBug,CurseForgeBoardSnapshot,GamePlatform,ModBoardsPollResult,NexusModCard} from "../types";
import type {ModUpdate} from "../lib/modUpdates";
import {activity} from "../lib/activity";

const labels={boards:"Mod posts, replies & followed boards",frameworks:"Core frameworks (UE4SS · RuneSchema · Settings Menu)",endorsements:"Mod endorsement reminders (15 min after download)",youtube:"YouTube channel uploads",github:"Check public GitHub releases from ID.txt",updates:"Installed mod updates",nexus:"Nexus Mods news",curseforge:"CurseForge news",crash:"Crash reports",scan:"Save fingerprints",tasks:"Finished tasks",system:"Launcher notices",toast:"Show pop-up notices"};
type Kind=Exclude<keyof typeof labels,"toast">;
const defaults={boards:true,frameworks:true,endorsements:true,youtube:true,github:true,updates:true,nexus:false,curseforge:false,crash:true,scan:true,tasks:false,system:true,toast:true};
const storage="sync.notification.options";
let prefs={...defaults};
try{
  const saved=JSON.parse(localStorage.getItem(storage)||"{}");
  for(const k of Object.keys(defaults) as (keyof typeof labels)[])if(typeof saved[k]==="boolean")prefs[k]=saved[k];
}catch{}
type Note={id:number;kind:Kind;text:string;time:number;read:boolean;destination?:string;card?:NexusModCard};
let notes:Note[]=[],serial=0;
let storefrontSnapshot:ModBoardsPollResult|null=null;
const listeners=new Set<()=>void>();
const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}};
const refresh=()=>listeners.forEach(fn=>fn());
const setNotes=(value:Note[])=>{notes=value;refresh()};
const setStorefrontSnapshot=(value:ModBoardsPollResult)=>{storefrontSnapshot=value;refresh()};
const readNotes=()=>notes;
const readPrefs=()=>prefs;
const readStorefrontSnapshot=()=>storefrontSnapshot;
export const useAlerts=()=>useSyncExternalStore(subscribe,readPrefs);
export const useStorefrontSnapshot=()=>useSyncExternalStore(subscribe,readStorefrontSnapshot);
const seen=new Set<string>();
export function notify(text:string,kind:Kind="system",key?:string,card?:NexusModCard,destination?:string){
  if(!prefs[kind]||!text.trim()||(key&&seen.has(key)))return;
  if(key)seen.add(key);
  // Never persist message bodies, signed links or exception details.
  const safe=text.replace(/(?:https?|nxm):\/\/\S+/gi,"[link]").replace(/(token|api[-_ ]?key|password|authorization)\s*[:=]\s*\S+/gi,"$1 [hidden]").slice(0,600);
  const first=notes[0];
  if(first&&first.kind===kind&&first.text===safe&&Date.now()-first.time<5000)return;
  setNotes([{id:++serial,kind,text:safe,time:Date.now(),read:false,card,destination},...notes].slice(0,100));
}
export function NotificationOptions(){
  const values=useAlerts();
  return <div className="space-y-2 text-xs">
    <p className="text-zinc-400 leading-relaxed">News checks for newly updated Dragonwilds mods every 30 minutes while Sync is visible. CurseForge requires your personal API key. Hourly GitHub checks send linked repository names to GitHub. File paths and installed versions stay on this device.</p>
    {(Object.keys(labels) as (keyof typeof labels)[]).map(k=><label key={k} className="flex justify-between gap-3 items-center py-1.5">
      {labels[k]}<input className="accent-amber-200 size-4" type="checkbox" checked={values[k]} onChange={e=>{
        prefs={...prefs,[k]:e.target.checked};
        try{localStorage.setItem(storage,JSON.stringify(prefs))}catch{}
        if(k!=="toast"&&!prefs[k])notes=notes.filter(n=>n.kind!==k);
        refresh();
      }}/></label>)}
  </div>
}
export function useNotifications(
  updates:ModUpdate[],
  ready:boolean,
  cf:boolean,
  activePlatform?:GamePlatform,
  activeFolder?:string|null
){
  const enabled=useAlerts();
  const followedBoards = useFollowedBoards();
  useEffect(()=>{
    if(ready&&enabled.updates){
      for(const u of updates)notify(u.installed.name+" · "+u.installed.version+" → "+u.file.version,"updates","update:"+u.project+":"+u.file.fileId);
      if(updates.length>0){
        const summary = updates.slice(0,3).map(u=>`${u.installed.name} → ${u.file.version}`).join(", ") + (updates.length>3?` (+${updates.length-3} more)`:"");
        void api.mobileBridgePublishEvent(
          "mod_update",
          `${updates.length} mod update${updates.length===1?"":"s"} available`,
          summary,
          "pc"
        ).catch(()=>{});
      }
    }
    if(ready){
      const nxCount = updates.filter(u=>u.project>0).length;
      const cfCount = updates.filter(u=>u.project<0).length;
      updatePollChannel("nexus",{status:"ok",updatesFound:nxCount,summary:nxCount?`${nxCount} mod update${nxCount===1?"":"s"}`:"Up to date"});
      updatePollChannel("curseforge",{status:"ok",updatesFound:cfCount,summary:cf?(cfCount?`${cfCount} mod update${cfCount===1?"":"s"}`:"Up to date"):"API key not linked"});
    }
  },[updates,ready,enabled.updates,cf]);

  // Register unified launcher poller
  useEffect(()=>{
    if(!ready)return;
    return registerPollHandler("launcher", async (force)=>{
      const offer = await checkForLauncherUpdate(force);
      updatePollChannel("launcher",{
        status:"ok",
        lastCheckedAt:Date.now(),
        updatesFound:offer?1:0,
        summary:offer?`v${offer.version} ready to install`:"Up to date",
      });
    });
  },[ready]);

  // Register unified optional Core Frameworks poller (UE4SS, RuneSchema, Settings Menu — never forced!)
  useEffect(()=>{
    if(!ready||!enabled.frameworks||!activePlatform||!activeFolder)return;
    let disposed=false;
    const checkFrameworks = async (force:boolean)=>{
      if(disposed)return;
      const rows = await api.checkCoreFrameworkUpdates(activePlatform, activeFolder, force);
      if(disposed)return;
      const available = rows.filter(r=>r.updateAvailable && r.latestVersion);
      for(const fw of available){
        const title = fw.loader==="runeschema"?"RuneSchema":fw.loader==="settingsmenu"?"Settings Menu":"UE4SS";
        notify(
          `${title} · v${fw.installedVersion || "?"} → v${fw.latestVersion} (${fw.source})`,
          "frameworks",
          `fw:${fw.loader}:${fw.latestVersion}`,
          undefined,
          "frameworks"
        );
        void api.mobileBridgePublishEvent(
          "mod_update",
          `${title} update v${fw.latestVersion}`,
          `Installed v${fw.installedVersion || "?"} → v${fw.latestVersion} (${fw.source})`,
          "pc"
        ).catch(()=>{});
      }
      updatePollChannel("frameworks",{
        status:"ok",
        lastCheckedAt:Date.now(),
        updatesFound:available.length,
        summary:available.length
          ? `${available.length} update${available.length===1?"":"s"} available`
          : `${rows.filter(r=>r.installed).length}/3 installed · Up to date`,
      });
    };
    const unregister = registerPollHandler("frameworks", checkFrameworks);
    const delay = window.setTimeout(()=>{ if(!document.hidden) void runPollChannel("frameworks", false); }, 11000);
    const timer = window.setInterval(()=>{ if(!document.hidden) void runPollChannel("frameworks", false); }, 25*60000);
    return ()=>{disposed=true;unregister();clearTimeout(delay);clearInterval(timer)};
  },[ready,enabled.frameworks,activePlatform,activeFolder]);

  // Register unified YouTube author channel poller (polite Atom RSS sync every 30m)
  useEffect(()=>{
    if(!ready||!enabled.youtube)return;
    let disposed=false;
    const checkYouTube = async (_force:boolean)=>{
      if(disposed)return;
      const saved = await api.authorGetYouTubeChannel().catch(()=>null);
      if(!saved){
        updatePollChannel("youtube",{status:"ok",lastCheckedAt:Date.now(),updatesFound:0,summary:"No channel linked"});
        return;
      }
      const fresh = await api.authorLinkYouTubeChannel(saved.handle || saved.channelId).catch(()=>saved);
      if(disposed)return;
      const latest = fresh.videos[0];
      const key = "sync.yt.latestVideoId";
      const prev = localStorage.getItem(key);
      if(latest){
        localStorage.setItem(key, latest.videoId);
        if(prev && prev !== latest.videoId){
          notify(
            `YouTube · New upload ready to embed: "${latest.title}"`,
            "youtube",
            `yt-vid:${latest.videoId}`,
            undefined,
            "author:youtube"
          );
        }
      }
      updatePollChannel("youtube",{
        status:"ok",
        lastCheckedAt:Date.now(),
        updatesFound:0,
        summary:`${fresh.handle || fresh.title} · ${fresh.videos.length} upload${fresh.videos.length===1?"":"s"}`,
      });
    };
    const unregister = registerPollHandler("youtube", checkYouTube);
    const delay = window.setTimeout(()=>{ if(!document.hidden) void runPollChannel("youtube", false); }, 16000);
    const timer = window.setInterval(()=>{ if(!document.hidden) void runPollChannel("youtube", false); }, 30*60000);
    return ()=>{disposed=true;unregister();clearTimeout(delay);clearInterval(timer)};
  },[ready,enabled.youtube]);

  // Polite mod board & author post/bug watcher (registered in unified poller — zero 429 spam!)
  useEffect(()=>{
    if(!ready||!enabled.boards)return;
    let disposed=false;
    async function pollBoards(_force=false){
      if(disposed)return;
      const nxIds = followedBoards.filter(b=>b.provider==="nexus"&&b.modId>0).map(b=>b.modId);
      const cfIds = followedBoards.filter(b=>b.provider==="curseforge"&&b.modId>0).map(b=>b.modId);
      const ghRepos = followedBoards.filter(b=>b.provider==="github"&&b.repo).map(b=>b.repo!);
      const res = await api.authorPollModBoards(nxIds, ghRepos, cfIds);
      if(disposed)return;
      setStorefrontSnapshot(res);

      // 1. Nexus account notices (fixed userByName(name: ...) query)
      if(typeof res.nexusUnreadNotifications === "number"){
        const prevKey = "sync.boards.nxNotifCount";
        const prevRaw = localStorage.getItem(prevKey);
        const prev = prevRaw !== null ? Number(prevRaw) : null;
        localStorage.setItem(prevKey, String(res.nexusUnreadNotifications));
        if(res.nexusUnreadNotifications > 0 && (prev === null || res.nexusUnreadNotifications > prev)){
          notify(
            `Nexus Mods · ${res.nexusUnreadNotifications} account notification${res.nexusUnreadNotifications===1?"":"s"} — open Nexus Inbox to review.`,
            "boards",
            `nx-notif:${res.nexusUnreadNotifications}`,
            undefined,
            "url:https://www.nexusmods.com/notifications"
          );
        }
      }

      // 2. Live Nexus Mods open bug reports & new replies across ALL authored/team mods
      //    Respects acknowledged bugs — never re-notifies until a new reply arrives or a brand-new bug is filed!
      const ackSnapshot = getAcknowledgedBugsSnapshot();
      const bugActivityKey = "sync.boards.nexusBugActivity";
      let prevBugActivity: Record<string, string> = {};
      try{ prevBugActivity = JSON.parse(localStorage.getItem(bugActivityKey)||"{}"); }catch{}
      const nextBugActivity: Record<string, string> = {...prevBugActivity};
      let unackOpenBugsCount = 0;
      for(const bug of res.recentNexusBugs || []){
        const acked = isBugAcknowledged(bug, ackSnapshot);
        if(!acked) unackOpenBugsCount += 1;
        const stamp = `${bug.status}|${bug.replyCount}|${bug.lastActivityAt || bug.createdAt}`;
        const prevStamp = prevBugActivity[bug.id];
        nextBugActivity[bug.id] = stamp;
        if(!acked && prevStamp !== stamp){
          const modLabel = bug.modName || (bug.modId ? `Nexus #${bug.modId}` : "Nexus Mod");
          const isReplyUpdate = prevStamp !== undefined && bug.replyCount > 0;
          const resurfaced = hasNewActivitySinceAck(bug, ackSnapshot);
          notify(
            `Nexus Bug${resurfaced ? " (New reply)" : ""} · ${modLabel}: "${bug.title}" (${bug.status.replace(/_/g, " ")} · by ${bug.reporter}${bug.replyCount > 0 ? ` · ${bug.replyCount} repl${bug.replyCount === 1 ? "y" : "ies"}` : ""})`,
            "boards",
            `nx-bug:${bug.id}:${stamp}`,
            undefined,
            "author:bugs"
          );
          if(isReplyUpdate || prevStamp === undefined){
            void api.mobileBridgePublishEvent(
              "board_activity",
              `${modLabel} · Bug report`,
              `"${bug.title}" by ${bug.reporter} (${bug.status.replace(/_/g, " ")})`,
              "replies"
            ).catch(()=>{});
          }
        }
      }
      localStorage.setItem(bugActivityKey, JSON.stringify(nextBugActivity));

      // 2b. Nexus authored mod comments, quarantined files & pending user media (zero extra API calls — from team-mods!)
      const commentKey = "sync.boards.nxComments";
      let prevComments: Record<string, number> = {};
      try{ prevComments = JSON.parse(localStorage.getItem(commentKey)||"{}"); }catch{}
      const nextComments: Record<string, number> = {...prevComments};
      for(const m of res.authoredMods || []){
        const k = String(m.modId);
        if(typeof m.commentCount === "number"){
          const before = prevComments[k];
          nextComments[k] = m.commentCount;
          if(before !== undefined && m.commentCount > before){
            const delta = m.commentCount - before;
            notify(
              `Nexus Comments · ${m.name}: +${delta} new comment${delta===1?"":"s"} (${m.commentCount} total)`,
              "boards",
              `nx-comment:${m.modId}:${m.commentCount}`,
              undefined,
              `url:${m.postsUrl}`
            );
          }
        }
        if((m.quarantinedFileCount ?? 0) > 0){
          notify(
            `Nexus Quarantine · ${m.name} has ${m.quarantinedFileCount} quarantined file${m.quarantinedFileCount===1?"":"s"}`,
            "boards",
            `nx-quarantine:${m.modId}:${m.quarantinedFileCount}`,
            undefined,
            `url:${m.postsUrl.replace("?tab=posts", "?tab=files")}`
          );
        }
      }
      localStorage.setItem(commentKey, JSON.stringify(nextComments));

      // 3. Live CurseForge project status & release notifications (authored workspace links + followed CF boards)
      const cfSnapKey = "sync.boards.cfProjects";
      let prevCf: Record<string, {statusCode?:number; latestFileId?:number|null; dateModified?:string}> = {};
      try{ prevCf = JSON.parse(localStorage.getItem(cfSnapKey)||"{}"); }catch{}
      const nextCf: Record<string, {statusCode?:number; latestFileId?:number|null; dateModified?:string}> = {...prevCf};
      let cfAttentionCount = 0;
      for(const proj of res.curseforgeProjects || []){
        const k = String(proj.projectId);
        const before = prevCf[k];
        nextCf[k] = {
          statusCode: proj.statusCode,
          latestFileId: proj.latestFileId ?? null,
          dateModified: proj.dateModified,
        };
        const needsAttention = proj.statusCode === 2 || proj.statusCode === 5 || proj.statusCode === 10 || proj.statusCode === 3;
        if(needsAttention) cfAttentionCount += 1;

        if(before && before.statusCode !== proj.statusCode){
          notify(
            `CurseForge · "${proj.name}" status changed to ${proj.statusLabel}`,
            "boards",
            `cf-status:${proj.projectId}:${proj.statusCode}`,
            undefined,
            `url:${proj.filesUrl || proj.pageUrl}`
          );
        } else if(!before && proj.isAuthored && (proj.statusCode === 2 || proj.statusCode === 5)){
          notify(
            `CurseForge · "${proj.name}" requires attention (${proj.statusLabel})`,
            "boards",
            `cf-attn:${proj.projectId}:${proj.statusCode}`,
            undefined,
            `url:${proj.filesUrl || proj.pageUrl}`
          );
        }

        const fileChanged = Boolean(
          before &&
          ((proj.latestFileId && before.latestFileId && proj.latestFileId !== before.latestFileId) ||
            (proj.dateModified && before.dateModified && proj.dateModified !== before.dateModified))
        );
        if(fileChanged){
          notify(
            `CurseForge · "${proj.name}" updated${proj.latestFileName ? ` (${proj.latestFileName})` : ""}`,
            "boards",
            `cf-update:${proj.projectId}:${proj.latestFileId || proj.dateModified}`,
            undefined,
            `url:${proj.pageUrl}`
          );
        }

        const followedCfBoard = followedBoards.find(x=>x.id===`curseforge:${proj.projectId}`);
        if(followedCfBoard){
          updateBoardSnapshot(followedCfBoard.id, {
            lastCheckedAt: Date.now(),
            lastKnownVersion: proj.latestFileName || followedCfBoard.lastKnownVersion,
            lastKnownUpdatedAt: proj.dateModified || followedCfBoard.lastKnownUpdatedAt,
            unreadCount: fileChanged ? followedCfBoard.unreadCount + 1 : followedCfBoard.unreadCount,
            lastSummary: `${proj.statusLabel}${proj.latestFileName ? ` · ${proj.latestFileName}` : ""}`,
          });
        }
      }
      localStorage.setItem(cfSnapKey, JSON.stringify(nextCf));

      // 4. Followed Nexus mod boards (version/update changes)
      for(const snap of res.followedNexus){
        const b = followedBoards.find(x=>x.id===`nexus:${snap.modId}`);
        if(!b) continue;
        const changed = Boolean(b.lastKnownUpdatedAt && snap.updatedAt && b.lastKnownUpdatedAt !== snap.updatedAt);
        if(changed){
          notify(
            `Followed board · ${snap.name} updated (${snap.version || "new activity"})`,
            "boards",
            `board-nx:${snap.modId}:${snap.updatedAt}`,
            undefined,
            `url:${b.postsUrl}`
          );
        }
        updateBoardSnapshot(b.id, {
          lastCheckedAt: Date.now(),
          lastKnownVersion: snap.version || b.lastKnownVersion,
          lastKnownUpdatedAt: snap.updatedAt || b.lastKnownUpdatedAt,
          unreadCount: changed ? b.unreadCount + 1 : b.unreadCount,
          lastSummary: changed ? `Updated to ${snap.version}` : b.lastSummary,
        });
      }

      // 5. Followed GitHub repo boards (new issues/replies!)
      for(const gh of res.followedGithub){
        const b = followedBoards.find(x=>x.id===`github:${gh.repo.toLowerCase()}`);
        if(!b) continue;
        const changed = Boolean(b.lastKnownUpdatedAt && gh.latestUpdatedAt && b.lastKnownUpdatedAt !== gh.latestUpdatedAt);
        if(changed){
          notify(
            `${b.name} · New discussion/reply: #${gh.latestIssueNumber} ${gh.latestIssueTitle}`,
            "boards",
            `board-gh:${gh.repo}:${gh.latestUpdatedAt}`,
            undefined,
            `url:${gh.htmlUrl || b.postsUrl}`
          );
        }
        updateBoardSnapshot(b.id, {
          lastCheckedAt: Date.now(),
          lastKnownUpdatedAt: gh.latestUpdatedAt || b.lastKnownUpdatedAt,
          lastKnownComments: gh.commentsCount,
          unreadCount: changed ? b.unreadCount + 1 : b.unreadCount,
          lastSummary: `#${gh.latestIssueNumber}: ${gh.latestIssueTitle}`,
        });
      }

      const cfCount = (res.curseforgeProjects || []).length;
      updatePollChannel("boards",{
        status:"ok",
        lastCheckedAt:Date.now(),
        updatesFound: unackOpenBugsCount + cfAttentionCount + (res.nexusUnreadNotifications ?? 0),
        summary:`Nexus: ${unackOpenBugsCount} active bug${unackOpenBugsCount===1?"":"s"} · CF: ${cfCount} project${cfCount===1?"":"s"} · ${followedBoards.length} followed`,
      });
    }
    const unregister = registerPollHandler("boards", pollBoards);
    const onManual = () => { void runPollChannel("boards", true); };
    window.addEventListener("sync-poll-boards", onManual);
    const delay = window.setTimeout(() => { if(!document.hidden) void runPollChannel("boards", false); }, 6500);
    const timer = window.setInterval(() => { if(!document.hidden) void runPollChannel("boards", false); }, 15 * 60000);
    return ()=>{disposed=true;unregister();window.removeEventListener("sync-poll-boards", onManual);clearTimeout(delay);clearInterval(timer)};
  },[ready,enabled.boards,followedBoards.length]);
  useEffect(()=>{
    const previous=new Set<number>();
    return activity.subscribe(()=>{
      for(const job of activity.read()){
        if(previous.has(job.id)||job.state==="Running")continue;
        previous.add(job.id);
        if(previous.size>200)previous.delete(previous.values().next().value!);
        if(job.state==="Failed")notify(job.title+" failed. Review the original task.","system");
        else notify([job.title,job.detail].filter(Boolean).join(" · "),"tasks");
      }
    });
  },[]);
  useEffect(()=>{
    if(!ready||(!enabled.nexus&&!enabled.curseforge))return;
    let disposed=false,last=0;
    async function news(){
      if(document.hidden||Date.now()-last<30*60000)return;
      last=Date.now();
      for(const provider of ["nexus","curseforge"] as const){
        if(disposed||!enabled[provider]||provider==="curseforge"&&!cf)continue;
        try{
          const cards=await api.searchNexusMods("","all","updated",1,provider);
          if(disposed)return;
          const key="sync.news."+provider;
          const prior=new Set<string>(JSON.parse(localStorage.getItem(key)||"[]"));
          const fresh=cards.slice(0,8).map(card=>({card,id:card.modId+"@"+card.updatedAt+"@"+card.version})).filter(v=>!prior.has(v.id));
          for(const {card,id} of fresh.slice(0,3).reverse())notify(card.name+" · "+card.version,provider,provider+":"+id,card);
          localStorage.setItem(key,JSON.stringify([...new Set([...fresh.map(v=>v.id),...prior])].slice(0,100)));
        }catch{ /* Keep the inbox quiet when offline. */ }
      }
    }
    const delay=window.setTimeout(news,1800);
    const timer=window.setInterval(news,60000);
    document.addEventListener("visibilitychange",news);
    return ()=>{disposed=true;clearTimeout(delay);clearInterval(timer);document.removeEventListener("visibilitychange",news)};
  },[ready,enabled.nexus,enabled.curseforge,cf]);
  return enabled;
}
export function NotificationNotch({open,setOpen,visit,onCheckUpdates,modUpdateCount=0}:{open:boolean;setOpen:(v:boolean)=>void;visit:(kind:Kind,card?:NexusModCard,destination?:string)=>void;onCheckUpdates?:()=>void|Promise<void>;modUpdateCount?:number}){
  const list=useSyncExternalStore(subscribe,readNotes);
  const followedBoards = useFollowedBoards();
  const pollChannels = usePollChannels();
  const storefrontFeed = useStorefrontSnapshot();
  const ackMap = useAcknowledgedBugs();
  const [showAckedBugs, setShowAckedBugs] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    title: string;
    actions: Array<{ label: string; icon: typeof Check; run: () => void | Promise<void>; danger?: boolean; dividerBefore?: boolean }>;
  } | null>(null);

  const openNexusBugs = storefrontFeed?.recentNexusBugs ?? [];
  const groupedNexusBugs = groupBugsByMod(openNexusBugs, ackMap);
  const unackBugs = openNexusBugs.filter((b) => !isBugAcknowledged(b, ackMap));
  const ackedBugsCount = openNexusBugs.length - unackBugs.length;
  const cfProjects = storefrontFeed?.curseforgeProjects ?? [];
  const unreadFollowedCount = followedBoards.reduce((sum, b) => sum + (b.unreadCount > 0 ? 1 : 0), 0);
  const storefrontBadgeCount = unackBugs.length + unreadFollowedCount;

  const openBugContextMenu = (
    e: React.MouseEvent,
    bug: AuthorNexusModBug,
    modBugsForGroup: AuthorNexusModBug[]
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const acked = isBugAcknowledged(bug, ackMap);
    const modName = bug.modName || (bug.modId ? `Mod #${bug.modId}` : "this mod");
    const quickSetStatus = async (status: string) => {
      try {
        await api.authorUpdateNexusModBug(bug.id, status, null);
        if (["fixed", "not_a_bug", "wont_fix", "duplicate", "known_issue"].includes(status)) {
          acknowledgeBug(bug);
        }
        void runPollChannel("boards", true);
      } catch (err) {
        notify(`Could not update bug status: ${String(err)}`, "system");
      }
    };
    const menuWidth = 236;
    const menuHeight = 290;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setCtxMenu({
      x,
      y,
      title: bug.title,
      actions: [
        acked
          ? {
              label: "Unacknowledge (restore)",
              icon: RotateCcw,
              run: () => unacknowledgeBug(bug.id),
            }
          : {
              label: "Acknowledge (hide until reply)",
              icon: EyeOff,
              run: () => acknowledgeBug(bug),
            },
        ...(modBugsForGroup.length > 1
          ? [
              {
                label: `Ack all ${modBugsForGroup.length} for ${modName.slice(0, 18)}`,
                icon: CheckCheck,
                run: () => acknowledgeBugs(modBugsForGroup),
              },
            ]
          : []),
        {
          label: "Open in Sync Bug Triage",
          icon: Wrench,
          dividerBefore: true,
          run: () => {
            close();
            visit("boards", undefined, "author:bugs");
          },
        },
        {
          label: "Mark Known Issue",
          icon: Check,
          dividerBefore: true,
          run: () => quickSetStatus("known_issue"),
        },
        {
          label: "Mark Fixed",
          icon: CheckCircle2,
          run: () => quickSetStatus("fixed"),
        },
        {
          label: "Mark Not a Bug",
          icon: EyeOff,
          run: () => quickSetStatus("not_a_bug"),
        },
        {
          label: "Open on Nexus Mods",
          icon: ExternalLink,
          dividerBefore: true,
          run: () => {
            close();
            void openLink(bug.url || "https://www.nexusmods.com/notifications");
          },
        },
        {
          label: "Copy title & link",
          icon: Copy,
          run: () => {
            void navigator.clipboard.writeText(
              `${bug.title}${bug.url ? ` — ${bug.url}` : ""}`
            );
          },
        },
      ],
    });
  };

  const openCfContextMenu = (e: React.MouseEvent, proj: CurseForgeBoardSnapshot) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 220));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 170));
    setCtxMenu({
      x,
      y,
      title: proj.name,
      actions: [
        {
          label: "Open Author Files",
          icon: ExternalLink,
          run: () => {
            close();
            void openLink(proj.filesUrl);
          },
        },
        {
          label: "Open Public Page",
          icon: ExternalLink,
          run: () => {
            close();
            void openLink(proj.pageUrl);
          },
        },
        {
          label: `Copy Project ID (#${proj.projectId})`,
          icon: Copy,
          run: () => {
            void navigator.clipboard.writeText(String(proj.projectId));
          },
        },
      ],
    });
  };
  const launcher=useLauncherUpdateState();
  const [settings,configure]=useState(false);
  const [drawerTab, setDrawerTab] = useState<"alerts" | "boards" | "sources">("alerts");
  const [checking,setChecking]=useState(false);
  const [checkResult,setCheckResult]=useState("");
  const dialog=useRef<HTMLDialogElement>(null);
  const bell=useRef<HTMLButtonElement>(null);
  const unread=list.filter(n=>!n.read).length;
  function close(){setCtxMenu(null);setOpen(false);configure(false)}
  async function queryUpdates(){
    if(checking)return;
    setChecking(true);
    setCheckResult("Syncing Nexus, CurseForge, GitHub, YouTube & Core Frameworks…");
    try{
      await Promise.all([
        pollAllSources(true),
        Promise.resolve(onCheckUpdates?.()).catch(()=>{}),
      ]);
      const freshErr = getLauncherUpdateError();
      if(launcher.offer){
        setCheckResult(`Sync v${launcher.offer.version} is available.`);
      }else if(freshErr){
        setCheckResult(freshErr);
      }else{
        setCheckResult(
          modUpdateCount>0
            ? `All sources synced · ${modUpdateCount} mod ${modUpdateCount===1?"update":"updates"} found.`
            : "All sources synced · Up to date."
        );
      }
    }catch(e){
      setCheckResult(String(e));
    }finally{
      setChecking(false);
    }
  }
  useEffect(()=>{
    if(!open)return;
    const el=dialog.current!;
    el.showModal();
    return ()=>{el.close();bell.current?.focus({preventScroll:true})};
  },[open]);
  const hasUpdate = Boolean(launcher.offer);
  const badgeCount = unread + (hasUpdate && !list.some(n => !n.read && n.destination === "launcher-update") ? 1 : 0);
  return <>
    <button type="button" ref={bell} title={hasUpdate ? `Update available · Sync v${launcher.offer!.version}` : "Notifications"} aria-label="Notifications" aria-expanded={open}
      aria-haspopup="dialog" onClick={()=>setOpen(true)}
      className={"relative w-8 h-8 rounded-md flex items-center justify-center transition-colors "+(open?"bg-white/[0.1] text-amber-200":hasUpdate?"bg-amber-400/15 text-amber-200 hover:bg-amber-400/25":"text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08]")}>
      <Bell size={15} strokeWidth={1.75}/>
      {badgeCount>0&&<span className="absolute top-1 right-1 min-w-[14px] h-[14px] px-1 rounded-full bg-amber-300 text-[9px] font-bold leading-[14px] text-zinc-950">{badgeCount>9?"9+":badgeCount}</span>}
    </button>
    {open&&createPortal(<dialog ref={dialog} onCancel={e=>{
      e.preventDefault();
      const openDialogs=Array.from(document.querySelectorAll("dialog[open]"));
      if(document.querySelector("dialog[data-top-modal][open]")||(openDialogs.length>1&&openDialogs[openDialogs.length-1]!==dialog.current))return;
      close();
    }} aria-label="Notifications" className="sync-inbox text-xs text-zinc-200"
      onPointerDown={e=>{
        if(ctxMenu && !(e.target as HTMLElement).closest("[data-inbox-ctx]")){
          setCtxMenu(null);
        }
        if(e.button!==0)return;
        const openDialogs=Array.from(document.querySelectorAll("dialog[open]"));
        if(document.querySelector("dialog[data-top-modal][open]")||(openDialogs.length>1&&openDialogs[openDialogs.length-1]!==dialog.current))return;
        if(e.target===dialog.current){
          const r=e.currentTarget.getBoundingClientRect();
          if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()
        }
      }}>
      <div className="sticky top-0 bg-[#17181e] p-4 flex items-center gap-2 border-b border-white/10">
        <h2 className="font-semibold text-sm flex-1">{settings?"Notification settings":"Notifications"}</h2>
        <button type="button" disabled={checking||launcher.checking} title="Check for Sync & mod updates" aria-label="Check for updates"
          onClick={()=>void queryUpdates()}
          className="p-1.5 rounded-md text-zinc-300 hover:text-amber-200 hover:bg-white/[0.06] disabled:opacity-50 transition-colors">
          <RefreshCw size={15} className={checking||launcher.checking?"animate-spin text-amber-200":""}/>
        </button>
        <button title="Notification settings" aria-label="Notification settings" aria-pressed={settings} onClick={()=>configure(!settings)}
          className="p-1.5 rounded-md hover:text-white hover:bg-white/[0.06] aria-pressed:text-amber-200 transition-colors"><Settings2 size={16}/></button>
        <button aria-label="Close notifications" data-controller-back className="p-1.5 rounded-md hover:text-white hover:bg-white/[0.06] transition-colors" onClick={close}><X size={16}/></button>
      </div>
      {!settings&&(checkResult||launcher.offer)&&(
        <div role="status" className={`px-4 py-2.5 border-b border-white/10 flex items-center justify-between gap-2 text-[11px] ${launcher.offer?"bg-amber-400/10 text-amber-100":"bg-white/[0.03] text-zinc-300"}`}>
          <span className="truncate">{launcher.offer?`Sync v${launcher.offer.version} is ready to install`:checkResult}</span>
          {launcher.offer&&(
            <button type="button" onClick={()=>{close();openLauncherUpdate()}}
              className="inline-flex items-center gap-1 rounded-md border border-amber-300/35 bg-amber-400/20 hover:bg-amber-400/30 px-2 py-1 font-semibold text-amber-100 shrink-0">
              <ArrowDownToLine size={12}/> Install
            </button>
          )}
        </div>
      )}
      {settings?<div className="p-4"><NotificationOptions/><button className="mt-3 text-amber-200" onClick={()=>configure(false)}>Back to notifications</button></div>:<>
        <div className="flex items-center gap-1 px-3 pt-2.5 pb-1.5 border-b border-white/[.07]">
          <button
            type="button"
            onClick={() => setDrawerTab("alerts")}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
              drawerTab === "alerts"
                ? "bg-amber-400/15 text-amber-200"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Alerts{unread > 0 ? ` (${unread})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab("boards")}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
              drawerTab === "boards"
                ? "bg-amber-400/15 text-amber-200"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <MessageSquare size={11} />
            Storefronts{storefrontBadgeCount > 0 ? ` (${storefrontBadgeCount})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab("sources")}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
              drawerTab === "sources"
                ? "bg-amber-400/15 text-amber-200"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Activity size={11} />
            Poll Status
          </button>
        </div>

        {drawerTab === "sources" ? (
          <div className="p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-zinc-400 pb-1">
              <span>Staggered, rate-limit-safe background polling</span>
              <button
                type="button"
                disabled={checking}
                onClick={() => void queryUpdates()}
                className="inline-flex items-center gap-1 text-amber-300 hover:underline disabled:opacity-45"
              >
                <RefreshCw size={10} className={checking ? "animate-spin" : ""} /> Sync All
              </button>
            </div>
            {(["launcher", "frameworks", "nexus", "curseforge", "github", "boards", "youtube"] as PollChannelId[]).map((id) => {
              const ch = pollChannels[id];
              const dotClass =
                ch.status === "checking"
                  ? "bg-amber-400 animate-pulse"
                  : ch.status === "ok"
                    ? "bg-emerald-400"
                    : ch.status === "cooldown"
                      ? "bg-amber-400"
                      : ch.status === "error"
                        ? "bg-rose-400"
                        : "bg-zinc-600";
              return (
                <div
                  key={id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-white/[.08] bg-white/[.02] px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                      <span className="font-medium text-zinc-100">{ch.label}</span>
                      <span className="text-[10px] text-zinc-500 ml-auto">
                        {formatPollAge(ch.lastCheckedAt)}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">
                      {ch.error ? ch.error : ch.summary}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={ch.status === "checking"}
                    onClick={() => void runPollChannel(id, true)}
                    title={`Refresh ${ch.label}`}
                    className="p-1.5 rounded-md text-zinc-400 hover:text-amber-200 hover:bg-white/[.07] disabled:opacity-40 shrink-0"
                  >
                    <RefreshCw size={12} className={ch.status === "checking" ? "animate-spin" : ""} />
                  </button>
                </div>
              );
            })}
          </div>
        ) : drawerTab === "boards" ? (
          <div className="p-3 space-y-3">
            {/* Quick Storefront Inboxes Row */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-zinc-400 pb-1 border-b border-white/[.07]">
              <span className="font-medium text-zinc-300">Nexus &amp; CurseForge Live Feed</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void runPollChannel("boards", true)}
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-amber-200"
                  title="Refresh Nexus & CurseForge feed now"
                >
                  <RefreshCw size={10} className={pollChannels.boards.status === "checking" ? "animate-spin" : ""} /> Sync
                </button>
                <button
                  type="button"
                  onClick={() => { close(); void openLink("https://www.nexusmods.com/notifications"); }}
                  className="inline-flex items-center gap-1 text-amber-300 hover:underline"
                >
                  Nexus <ExternalLink size={10} />
                </button>
                <button
                  type="button"
                  onClick={() => { close(); void openLink("https://authors.curseforge.com/#/projects"); }}
                  className="inline-flex items-center gap-1 text-orange-300 hover:underline"
                >
                  CurseForge <ExternalLink size={10} />
                </button>
              </div>
            </div>

            {/* 1. Consolidated Live Nexus Mods Open Bug Reports (Grouped by Mod · Right-click to Ack) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]">
                <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-zinc-400">
                  <ProviderBadge provider="nexus" iconOnly />
                  Nexus Bugs ({unackBugs.length})
                </span>
                <div className="flex items-center gap-2">
                  {unackBugs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => acknowledgeBugs(unackBugs)}
                      className="text-zinc-400 hover:text-amber-200 transition-colors"
                      title="Acknowledge all open bugs (hide until someone responds)"
                    >
                      Ack all
                    </button>
                  )}
                  {ackedBugsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAckedBugs((v) => !v)}
                      className={`transition-colors ${showAckedBugs ? "text-amber-200" : "text-zinc-400 hover:text-zinc-200"}`}
                    >
                      {showAckedBugs ? "Hide acked" : `Acked (${ackedBugsCount})`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      visit("boards", undefined, "author:bugs");
                    }}
                    className="text-amber-300 hover:underline font-medium"
                  >
                    Triage All →
                  </button>
                </div>
              </div>

              {unackBugs.length === 0 && !showAckedBugs ? (
                <div className="rounded-lg border border-white/[.07] bg-white/[.02] px-3 py-2.5 text-[11px] text-zinc-400 flex items-center justify-between gap-2">
                  <span>
                    {ackedBugsCount > 0
                      ? `All caught up · ${ackedBugsCount} acknowledged bug${ackedBugsCount === 1 ? "" : "s"} watching for replies.`
                      : "No open Nexus bug reports across your authored mods."}
                  </span>
                  {ackedBugsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAckedBugs(true)}
                      className="text-amber-300 hover:underline shrink-0"
                    >
                      Show
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {groupedNexusBugs.map((group) => {
                    const visibleBugs = showAckedBugs ? group.bugs : group.unacknowledgedBugs;
                    if (visibleBugs.length === 0) return null;
                    return (
                      <div
                        key={group.groupKey}
                        className="rounded-xl border border-white/[.08] bg-white/[.02] overflow-hidden"
                      >
                        <div className="px-2.5 py-1.5 bg-white/[.025] border-b border-white/[.06] flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-zinc-200 truncate">
                            {group.modName}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {group.newReplyCount > 0 && (
                              <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-amber-300 text-zinc-950">
                                {group.newReplyCount} new repl{group.newReplyCount === 1 ? "y" : "ies"}
                              </span>
                            )}
                            <span className="text-[10px] text-zinc-400">
                              {visibleBugs.length} bug{visibleBugs.length === 1 ? "" : "s"}
                            </span>
                            {group.unacknowledgedBugs.length > 0 && (
                              <button
                                type="button"
                                onClick={() => acknowledgeBugs(group.unacknowledgedBugs)}
                                title={`Acknowledge all bugs for ${group.modName}`}
                                className="p-0.5 rounded text-zinc-500 hover:text-amber-200 hover:bg-white/[.08]"
                              >
                                <CheckCheck size={12} />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="divide-y divide-white/[.05]">
                          {visibleBugs.map((bug) => {
                            const acked = isBugAcknowledged(bug, ackMap);
                            const resurfaced = hasNewActivitySinceAck(bug, ackMap);
                            return (
                              <div
                                key={bug.id}
                                onContextMenu={(e) => openBugContextMenu(e, bug, group.bugs)}
                                className={`flex items-start gap-1.5 transition-colors ${
                                  resurfaced
                                    ? "bg-amber-300/[.07] hover:bg-amber-300/[.12]"
                                    : acked
                                      ? "opacity-60 hover:opacity-90 hover:bg-white/[.03]"
                                      : "hover:bg-rose-500/[.07]"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    close();
                                    visit("boards", undefined, "author:bugs");
                                  }}
                                  title="Click to open in Bug Triage · Right-click to acknowledge or change status"
                                  className="flex-1 min-w-0 text-left px-2.5 py-2 space-y-0.5"
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <span className="font-medium text-zinc-100 text-[11.5px] leading-snug line-clamp-1">
                                      <Bug size={11} className="inline mr-1 text-rose-300" />
                                      {bug.title}
                                    </span>
                                    <span className="px-1.5 py-0.2 rounded text-[9px] font-semibold bg-rose-500/20 text-rose-200 capitalize shrink-0">
                                      {bug.status.replace(/_/g, " ")}
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-zinc-400 truncate flex items-center gap-1.5">
                                    <span>by {bug.reporter}</span>
                                    {bug.replyCount > 0 && (
                                      <span>· {bug.replyCount} repl{bug.replyCount === 1 ? "y" : "ies"}</span>
                                    )}
                                    {resurfaced && (
                                      <span className="text-amber-300 font-semibold">· New response!</span>
                                    )}
                                    {acked && <span className="text-zinc-500">· Acknowledged</span>}
                                  </div>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => (acked ? unacknowledgeBug(bug.id) : acknowledgeBug(bug))}
                                  title={
                                    acked
                                      ? "Unacknowledge bug"
                                      : "Acknowledge (hide until someone replies)"
                                  }
                                  className="p-2 text-zinc-500 hover:text-amber-200 shrink-0"
                                >
                                  {acked ? <RotateCcw size={12} /> : <Check size={12} />}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                  <p className="text-[10px] text-zinc-500 px-0.5">
                    Tip: Right-click any bug to acknowledge, update status, or jump to Bug Triage.
                  </p>
                </div>
              )}
            </div>

            {/* 2. Live CurseForge Projects & Review Status */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <ProviderBadge provider="curseforge" iconOnly />
                  CurseForge Projects ({cfProjects.length})
                </span>
                {cfProjects.length === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      visit("boards", undefined, "author:publish");
                    }}
                    className="text-orange-300 hover:underline normal-case font-medium"
                  >
                    + Link Project
                  </button>
                )}
              </div>
              {cfProjects.length === 0 ? (
                <div className="rounded-lg border border-white/[.07] bg-white/[.02] px-3 py-2 text-[11px] text-zinc-500">
                  Link a CurseForge project in Mod Author (or follow a CurseForge mod) to track review status &amp; updates here.
                </div>
              ) : (
                cfProjects.slice(0, 8).map((proj) => {
                  const statusTone =
                    proj.statusCode === 4
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-400/25"
                      : proj.statusCode === 2 || proj.statusCode === 5
                        ? "bg-rose-500/15 text-rose-200 border-rose-400/30"
                        : "bg-orange-500/15 text-orange-200 border-orange-400/30";
                  return (
                    <button
                      key={proj.projectId}
                      type="button"
                      onContextMenu={(e) => openCfContextMenu(e, proj)}
                      onClick={() => {
                        close();
                        void openLink(proj.isAuthored ? proj.filesUrl : proj.pageUrl);
                      }}
                      className="w-full text-left rounded-lg border border-white/[.08] bg-white/[.02] hover:bg-white/[.06] p-2.5 space-y-1 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-zinc-100 text-[11.5px] truncate">
                          {proj.name}
                        </span>
                        <span className={`px-1.5 py-0.2 rounded text-[9.5px] font-semibold border shrink-0 ${statusTone}`}>
                          {proj.statusLabel}
                        </span>
                      </div>
                      <div className="text-[10.5px] text-zinc-400 truncate">
                        CF #{proj.projectId}
                        {proj.latestFileName ? ` · ${proj.latestFileName}` : ""}
                        {proj.downloads > 0 ? ` · ${proj.downloads.toLocaleString()} dl` : ""}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* 3. Followed Mod Boards */}
            <div className="space-y-1.5 pt-1 border-t border-white/[.07]">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
                Followed Boards ({followedBoards.length})
              </div>
              {followedBoards.length === 0 ? (
                <div className="p-4 text-center text-zinc-500 text-[11px] space-y-1">
                  <p>No followed mod boards yet.</p>
                  <p>Right-click any mod or click Follow in Mod Author to track its Posts &amp; Bugs here.</p>
                </div>
              ) : (
                followedBoards.map((b) => (
                  <div
                    key={b.id}
                    className="rounded-lg border border-white/10 bg-white/[.02] p-2.5 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-100 truncate flex items-center gap-1.5">
                          <span>{b.name}</span>
                          {b.unreadCount > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full text-[9.5px] font-bold bg-amber-400 text-zinc-950">
                              {b.unreadCount}
                            </span>
                          )}
                        </div>
                        <div className="text-[10.5px] text-zinc-500 truncate">
                          {b.provider === "nexus" ? "Nexus Mods" : b.provider === "github" ? "GitHub" : "CurseForge"}
                          {b.author ? ` · ${b.author}` : ""}
                          {b.lastSummary ? ` · ${b.lastSummary}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        title="Unfollow board"
                        onClick={() => unfollowModBoard(b.id)}
                        className="p-1 rounded text-zinc-500 hover:text-rose-300"
                      >
                        <BellOff size={12} />
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          markBoardRead(b.id);
                          close();
                          void openLink(b.postsUrl);
                        }}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium bg-amber-400/15 hover:bg-amber-400/25 text-amber-200 border border-amber-400/30"
                      >
                        <MessageSquare size={11} /> Open Posts
                      </button>
                      {b.bugsUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            markBoardRead(b.id);
                            close();
                            void openLink(b.bugsUrl!);
                          }}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-300"
                        >
                          Bugs
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
        <>
        <div className="flex items-center gap-4 p-3 text-zinc-400"><span className="mr-auto">{unread} unread</span>
          <button disabled={!unread} className="inline-flex gap-1 items-center disabled:opacity-50 hover:text-white" onClick={()=>setNotes(list.map(n=>({...n,read:true})))}><CheckCheck size={14}/>Mark all read</button>
          <button disabled={!list.length} onClick={()=>setNotes([])}>Clear all</button></div>
        {!list.length&&<div className="p-8 text-center text-zinc-400"><Bell size={22} className="mx-auto mb-3"/>No notifications this session.</div>}
        {list.map(n=>{
          const isLauncherUpdate=n.destination==="launcher-update";
          const directUrl = n.destination?.startsWith("url:") ? n.destination.slice(4) : null;
          const Icon=isLauncherUpdate?ArrowDownToLine:n.kind==="endorsements"?Heart:n.kind==="frameworks"?Box:n.kind==="youtube"?Youtube:n.kind==="boards"?MessageSquare:n.card?Newspaper:n.kind==="scan"?Fingerprint:n.kind==="crash"?TriangleAlert:n.kind==="updates"?ArrowUpCircle:Info;
          const link=isLauncherUpdate||Boolean(directUrl)||n.destination==="frameworks"||n.destination==="endorsements"||n.destination==="author:youtube"||n.card||["scan","crash","updates","frameworks","youtube","endorsements"].includes(n.kind);
          return <div className="flex items-start border-t border-white/[.07]" key={n.id}>
            <button className="flex flex-1 text-left gap-3 p-4 min-w-0 hover:bg-white/[.035]" onClick={()=>{
              setNotes(list.map(x=>x.id===n.id?{...x,read:true}:x));
              if(isLauncherUpdate){close();openLauncherUpdate();}
              else if(n.destination==="endorsements"||n.kind==="endorsements"){close();window.dispatchEvent(new Event("sync-open-endorsements"));}
              else if(directUrl){close();void openLink(directUrl);}
              else if(link){close();visit(n.kind,n.card,n.destination)}
            }}>
              <Icon size={16} className={n.read?"text-zinc-500":"text-amber-200"}/>
              <div className="flex-1 min-w-0"><div className="flex justify-between text-[11px] text-zinc-400 mb-1"><span>{labels[n.kind]}</span>{new Date(n.time).toLocaleTimeString()}</div>
                <p className={"break-words leading-relaxed "+(n.read?"text-zinc-400":"text-white")}>{n.text}</p>
              </div>{link&&<ChevronRight size={13}/>}
            </button>
            <button aria-label="Dismiss notification" className="p-3 text-zinc-500 hover:text-white" onClick={()=>setNotes(list.filter(x=>x.id!==n.id))}><X size={13}/></button>
          </div>
        })}
        </>
        )}
      </>}
      {ctxMenu && (
        <div
          data-inbox-ctx=""
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-50 w-60 rounded-xl border border-white/15 bg-[#14161e]/98 backdrop-blur-md p-1.5 text-xs text-zinc-100 shadow-2xl"
        >
          <div className="mx-1 mb-1 truncate border-b border-white/[.08] px-2 py-1 text-[10.5px] font-semibold text-zinc-400">
            {ctxMenu.title}
          </div>
          {ctxMenu.actions.map((act, i) => {
            const ActIcon = act.icon;
            return (
              <div key={act.label}>
                {act.dividerBefore && i > 0 && <hr className="my-1 border-white/[.08]" />}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const fn = act.run;
                    setCtxMenu(null);
                    void fn();
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                    act.danger
                      ? "text-rose-300 hover:bg-rose-500/15"
                      : "text-zinc-200 hover:bg-white/[.09]"
                  }`}
                >
                  <ActIcon size={13} className="shrink-0 text-zinc-400" />
                  <span className="truncate">{act.label}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </dialog>,document.body)}
  </>
}
