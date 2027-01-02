type Range = { from: number; to: number };

export function selectedRanges(duration: number, from: number, to: number, cut: boolean): Range[] {
  if (![duration, from, to].every(Number.isFinite) || from < 0 || to <= from || to > duration + 0.005) {
    throw Error("Choose a start and end inside the clip.");
  }
  to = Math.min(to, duration);
  const ranges = cut
    ? [{ from: 0, to: from }, { from: to, to: duration }].filter(r => r.to > r.from)
    : [{ from, to }];
  if (!ranges.length || ranges.some(r => r.to - r.from < 0.05)) {
    throw Error("Leave at least 0.05 seconds in each part of the clip.");
  }
  return ranges;
}

async function seek(video: HTMLVideoElement, time: number, signal?: AbortSignal) {
  if (signal?.aborted || video.error || !video.isConnected) throw Error("Clip export interrupted.");
  if (video.currentTime === time && video.readyState >= 2 && !video.seeking) return;
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      cleanup();
      if (signal?.aborted || !video.isConnected || video.error) {
        reject(Error("Clip export interrupted."));
      } else {
        resolve();
      }
    };
    const fail = (msg = "Could not seek to the selected frame.") => {
      cleanup();
      reject(Error(msg));
    };
    const onAbort = () => fail("Clip export interrupted.");
    const timer = window.setTimeout(() => fail(), 10000);
    function cleanup() {
      clearTimeout(timer);
      video.removeEventListener("seeked", done);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    }
    const onError = () => fail();
    video.addEventListener("seeked", done);
    video.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (!video.isConnected || signal?.aborted) {
      fail("Clip export interrupted.");
      return;
    }
    video.currentTime = time;
  });
}

export async function exportClip(video: HTMLVideoElement, ranges: Range[], mute: boolean, signal?: AbortSignal) {
  const player = video as HTMLVideoElement & {captureStream?: () => MediaStream};
  if (!player.captureStream || !MediaRecorder.isTypeSupported("video/webm")) {
    throw Error("This WebView cannot export WebM clips.");
  }
  if (signal?.aborted || !video.isConnected || video.error) {
    throw Error("Clip export interrupted.");
  }
  video.pause();
  const original = { playbackRate: video.playbackRate, muted: video.muted, currentTime: video.currentTime, loop: video.loop };
  await seek(video, ranges[0].from, signal);
  if (signal?.aborted || !video.isConnected || video.error) {
    throw Error("Clip export interrupted.");
  }
  const source = player.captureStream();
  try {
    video.playbackRate = 1;
    video.muted = mute;
    video.loop = false;
    const stream = mute ? new MediaStream(source.getVideoTracks()) : source;
    if (!stream.getVideoTracks().length) throw Error("No video track found.");
    const recorder = new MediaRecorder(stream, {mimeType: "video/webm"});
    const chunks: Blob[] = [];
    let bytes = 0;
    return await new Promise<Blob>((resolve, reject) => {
      let index = 0;
      let timer = 0;
      let complete = false;
      let aborted = false;
      let settled = false;
      const onAbort = () => stop(Error("Clip export interrupted."));
      signal?.addEventListener("abort", onAbort, { once: true });
      function stop(error?: unknown) {
        clearInterval(timer);
        if (error) {
          aborted = true;
          if (!settled) {
            settled = true;
            signal?.removeEventListener("abort", onAbort);
            reject(error);
          }
        } else {
          complete = true;
        }
        if (recorder.state !== "inactive") {
          try { recorder.stop(); } catch { /* already inactive */ }
        }
      }
      const isInactive = () => recorder.state === "inactive";
      async function playPart() {
        if (aborted || signal?.aborted || !video.isConnected || video.error || isInactive()) {
          stop(Error("Clip export interrupted."));
          return;
        }
        if (index > 0) {
          if (recorder.state === "recording") recorder.pause();
          video.pause();
          await seek(video, ranges[index].from, signal);
          if (aborted || signal?.aborted || !video.isConnected || video.error || isInactive()) {
            stop(Error("Clip export interrupted."));
            return;
          }
          if (recorder.state === "paused") recorder.resume();
        }
        await video.play();
        if (aborted || signal?.aborted || !video.isConnected || video.error || isInactive()) {
          stop(Error("Clip export interrupted."));
          return;
        }
        timer = window.setInterval(() => {
          if (aborted || signal?.aborted || !video.isConnected || video.error) stop(Error("Clip export interrupted."));
          else if (video.currentTime >= ranges[index].to || video.ended) {
            clearInterval(timer);
            if (++index < ranges.length) void playPart().catch(stop);
            else stop();
          } else if (video.paused) stop(Error("Clip export interrupted."));
        }, 20);
      }
      recorder.ondataavailable = event => {
        bytes += event.data.size;
        if (bytes > 128 * 1024 * 1024) stop(Error("Select a shorter clip. The maximum edited file size is 128 MiB."));
        else chunks.push(event.data);
      };
      recorder.onerror = () => stop(Error("Could not encode the clip."));
      recorder.onstop = () => {
        clearInterval(timer);
        signal?.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        if (!aborted && !signal?.aborted && (complete || (video.ended && index === ranges.length - 1)) && bytes) {
          resolve(new Blob(chunks, {type:"video/webm"}));
        } else reject(Error("Clip export interrupted."));
      };
      recorder.start(1000);
      void playPart().catch(stop);
    });
  } finally {
    video.pause();
    source.getTracks().forEach(track => track.stop());
    if (video.isConnected && !video.error) {
      Object.assign(video, original);
    }
  }
}

function sampleTime(ranges: Range[], offset: number) {
  for (const {from, to} of ranges) {
    if (offset < to - from) return from + offset;
    offset -= to - from;
  }
  return ranges[ranges.length - 1].to;
}

const yieldFrame = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

export async function exportGif(video: HTMLVideoElement, ranges: Range[], targetMiB: number, report: (msg: string) => void, signal?: AbortSignal) {
  if (!Number.isFinite(targetMiB) || targetMiB < 0.1 || targetMiB > 50) {
    throw Error("Choose a GIF size from 0.1 to 50 MiB.");
  }
  const limit = Math.floor(targetMiB * 1024 * 1024);
  const seconds = ranges.reduce((total, r) => total + r.to - r.from, 0);
  if (seconds > 120) throw Error("Choose up to two minutes for an animated GIF.");
  if (signal?.aborted || !video.isConnected || video.error) throw Error("Clip export interrupted.");
  const { GIFEncoder, quantize, applyPalette } = await import("gifenc");
  if (signal?.aborted || !video.isConnected || video.error) throw Error("Clip export interrupted.");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", {willReadFrequently: true});
  if (!context || !video.videoWidth || !video.videoHeight) throw Error("Wait for the video to load.");
  const aspect = video.videoHeight / video.videoWidth;
  let frames = Math.min(240, Math.max(2, Math.ceil(seconds * 12)), Math.floor(limit / 4000));
  let width = Math.min(video.videoWidth, 720, 720 / aspect, Math.sqrt(limit / (frames * aspect * 0.4)));
  const position = video.currentTime;
  video.pause();
  try {
    for (let pass = 0; pass < 5; pass++) {
      if (signal?.aborted || !video.isConnected || video.error) throw Error("Clip export interrupted.");
      canvas.width = Math.max(1, Math.floor(width));
      canvas.height = Math.max(1, Math.round(canvas.width * aspect));
      const gif = GIFEncoder();
      const tick = (i: number) => Math.round(100 * i * seconds / frames);
      for (let i = 0; i < frames; i++) {
        if (signal?.aborted || !video.isConnected || video.error) throw Error("Clip export interrupted.");
        report(`Encoding GIF · ${canvas.width} × ${canvas.height} · ${Math.floor(i * 100 / frames)}%`);
        await seek(video, sampleTime(ranges, i * seconds / frames), signal);
        if (signal?.aborted || !video.isConnected || video.error) throw Error("Clip export interrupted.");
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const {data} = context.getImageData(0, 0, canvas.width, canvas.height);
        const palette = quantize(data, 128, {format: "rgb444"});
        const indexed = applyPalette(data, palette, "rgb444");
        gif.writeFrame(indexed, canvas.width, canvas.height, {
          palette, delay: 10 * (tick(i + 1) - tick(i)), repeat: 0
        });
        if (i % 4 === 3) {
          await yieldFrame();
          if (signal?.aborted || !video.isConnected || video.error) throw Error("Clip export interrupted.");
        }
      }
      gif.finish();
      const bytes = gif.bytes();
      if (bytes.byteLength <= limit) return new Blob([bytes], {type: "image/gif"});
      // Retry against the actual encoded size. Keep timing when reducing frame count.
      const ratio = limit / bytes.byteLength;
      if (width < 150) frames = Math.max(2, Math.floor(frames * ratio * 0.85));
      else width *= Math.sqrt(ratio) * 0.87;
    }
    throw Error("Unable to reach that size. Try a shorter section or raise the limit.");
  } finally {
    if (video.isConnected && !video.error) {
      video.currentTime = position;
    }
  }
}
