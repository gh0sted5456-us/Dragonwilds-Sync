export const signals = {
  stall: {name:"Stalls", style:"bg-fuchsia-400/15 text-fuchsia-200"},
  crash: {name:"Crashes", style:"bg-rose-500/15 text-rose-200"},
  compatibility: {name:"Incompatibilities", style:"bg-orange-400/15 text-orange-200"},
  asset: {name:"Invalid assets", style:"bg-amber-400/15 text-amber-200"},
  ping: {name:"High ping", style:"bg-sky-400/15 text-sky-200"},
  network: {name:"Network errors", style:"bg-violet-400/15 text-violet-200"}
};
export type Signal = keyof typeof signals;
export const kinds = Object.keys(signals) as Signal[];
export type SignalFilter = Signal | "all" | "issues";
const test = {
  stall:/\b(?:hang detected|detected (?:a )?(?:game thread )?(?:hang|stall)|(?:game|render|rhi) ?thread (?:timed out|has stalled|is hung|stalled)|watchdog timeout|thread heartbeat timeout|stall detected)\b/i,
  crash:/\b(?:fatal error|lowlevelfatalerror|unhandled exception|exception_access_violation|assertion failed|objectserializationerror|segmentation fault|stack overflow|gpu crashed|out of video memory)\b/i,
  compatibility:/\b(?:incompatible|unsupported (?:engine |game |mod |api )?version|serial size mismatch|version mismatch|signature scan failed|failed to find (?:a )?signature|missing (?:required )?dependenc(?:y|ies)|(?:UE4SS|RuneSchema) version (?:too old|too new|not supported))\b/i,
  asset:/\b(?:invalid (?:asset|package|object path|soft object)|missing (?:asset|package)|objectserializationerror|serial size mismatch|(?:failed|unable) to (?:resolve|load|find|open) (?:an? )?(?:asset|package|object|\/|['"]?\/game)|can(?:not|'t) find file for (?:asset|package)|could(?: not|n't) find (?:file for )?package|failed to load ['"]?\/)/i,
  network:/\b(?:connection (?:timed out|failed|lost|refused|reset)|network failure|connectiontimeout|pendingconnectionfailure|EOS_(?:NoConnection|TimedOut|ServiceFailure|InvalidAuth|Auth_InvalidToken)|(?:LogEOS\w*|EOSSDK|LogNet)\s*:\s*(?:error|fatal)\b)/i
};
const delay=/\b(?:ping|rtt|latency)\s*(?:[:=]|is)?\s*(\d+(?:\.\d+)?)\s*(?:ms|msec|milliseconds?)\b/gi;
export function classify(line:string):Signal[]{
  if(!line)return [];
  line=line.replace(/\b(?:no|0)\s+(?:fatal errors?|crash(?:es)?|incompatibilities|invalid assets?|missing dependencies|network failures?|unhandled exceptions?)\b/gi,"");
  const found:Signal[]=[];
  if(test.stall.test(line)&&!/\bno (?:hang|stall) detected/i.test(line))found.push("stall");
  if(test.crash.test(line))found.push("crash");
  if(test.compatibility.test(line))found.push("compatibility");
  if(test.asset.test(line))found.push("asset");
  if(test.network.test(line))found.push("network");
  if(/\b(?:ping|rtt|latency)\b/i.test(line) && !/\b(?:limit|threshold|max allowed|timeout setting)\b/i.test(line)){
    for(const m of line.replace(/\b(ping|rtt|latency)\s*\(ms\)\s*[:=]\s*(\d+(?:\.\d+)?)/gi,"$1 $2 ms").matchAll(delay))if(Number(m[1])>150){found.push("ping");break}
  }
  return found;
}
export function accepts(tags:Signal[],filter:SignalFilter){
  return filter==="all" || (filter==="issues"?tags.length>0:tags.includes(filter));
}
