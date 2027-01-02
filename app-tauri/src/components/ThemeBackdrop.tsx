import type { AppThemeId } from "../lib/themes";

interface ThemeBackdropProps {
  theme: AppThemeId;
  bgOpacity: number;
}

/**
 * Renders signature non-interactive visual atmosphere tailored to each theme
 * (e.g. 80's Glam neon lightning bolts + perspective synthwave grid, OSRS
 * carved stone border/rune filigree, Glass liquid prism sheen, Light sunbeams,
 * Dark forge-ember glow). Blends cleanly with the user's background depth slider.
 */
export function ThemeBackdrop({ theme, bgOpacity }: ThemeBackdropProps) {
  // Keep signature flair strong even when background artwork is turned up
  const flairOpacity = Math.max(0.45, 1 - (bgOpacity / 100) * 0.38);

  if (theme === "glam80s") {
    return (
      <div
        className="fixed inset-0 pointer-events-none select-none z-[1] overflow-hidden glam-stage"
        style={{ opacity: flairOpacity }}
        aria-hidden="true"
      >
        {/* Synthwave sunset orb */}
        <svg
          className="absolute right-[6%] top-[10%] w-[360px] h-[360px] opacity-35 glam-sun"
          viewBox="0 0 240 240"
          fill="none"
        >
          <defs>
            <linearGradient id="glam-sun-grad" x1="120" y1="12" x2="120" y2="228" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ffe853" />
              <stop offset="48%" stopColor="#ff3fa4" />
              <stop offset="100%" stopColor="#8b2bff" />
            </linearGradient>
            <mask id="glam-sun-stripes">
              <rect width="240" height="240" fill="white" />
              <rect y="128" width="240" height="6" fill="black" />
              <rect y="144" width="240" height="8" fill="black" />
              <rect y="162" width="240" height="10" fill="black" />
              <rect y="182" width="240" height="13" fill="black" />
              <rect y="204" width="240" height="16" fill="black" />
            </mask>
          </defs>
          <circle cx="120" cy="120" r="108" fill="url(#glam-sun-grad)" mask="url(#glam-sun-stripes)" />
        </svg>

        {/* Perspective 80's neon horizon laser grid */}
        <svg
          className="absolute inset-x-0 bottom-0 w-full h-[38vh] opacity-40"
          viewBox="0 0 1200 320"
          preserveAspectRatio="none"
          fill="none"
        >
          <defs>
            <linearGradient id="glam-grid-fade" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff2bd6" stopOpacity="0" />
              <stop offset="20%" stopColor="#ff2bd6" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#00f0ff" stopOpacity="0.85" />
            </linearGradient>
          </defs>
          {/* Horizontal depth lines */}
          <line x1="0" y1="32" x2="1200" y2="32" stroke="#ff2bd6" strokeOpacity="0.45" strokeWidth="1.2" />
          <line x1="0" y1="58" x2="1200" y2="58" stroke="#ff2bd6" strokeOpacity="0.5" strokeWidth="1.2" />
          <line x1="0" y1="92" x2="1200" y2="92" stroke="#d946ef" strokeOpacity="0.52" strokeWidth="1.3" />
          <line x1="0" y1="136" x2="1200" y2="136" stroke="#a855f7" strokeOpacity="0.55" strokeWidth="1.4" />
          <line x1="0" y1="190" x2="1200" y2="190" stroke="#38bdf8" strokeOpacity="0.58" strokeWidth="1.5" />
          <line x1="0" y1="256" x2="1200" y2="256" stroke="#00f0ff" strokeOpacity="0.62" strokeWidth="1.7" />
          {/* Converging perspective rays */}
          {[-420, -260, -120, 0, 140, 280, 420, 560, 700, 840, 980, 1120, 1260, 1420, 1600].map((x, idx) => (
            <line
              key={idx}
              x1="600"
              y1="10"
              x2={x}
              y2="320"
              stroke="url(#glam-grid-fade)"
              strokeWidth="1.25"
            />
          ))}
        </svg>

        {/* Electric 80's Glam Lightning Bolts (left, top-right, bottom-right) */}
        <svg
          className="absolute left-[4%] top-[8%] w-[210px] h-[300px] glam-bolt glam-bolt-a"
          viewBox="0 0 180 260"
          fill="none"
        >
          <defs>
            <linearGradient id="bolt-hot-pink" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#fff3a1" />
              <stop offset="42%" stopColor="#ff2bd6" />
              <stop offset="100%" stopColor="#00f0ff" />
            </linearGradient>
            <filter id="bolt-glow-1" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <polygon
            points="102,8 28,128 84,128 52,248 156,104 96,104"
            fill="url(#bolt-hot-pink)"
            fillOpacity="0.22"
            stroke="url(#bolt-hot-pink)"
            strokeWidth="3"
            strokeLinejoin="miter"
            filter="url(#bolt-glow-1)"
          />
          <polyline
            points="96,24 44,118 89,118 66,216"
            stroke="#ffffff"
            strokeOpacity="0.7"
            strokeWidth="1.5"
          />
        </svg>

        <svg
          className="absolute right-[3%] top-[22%] w-[180px] h-[250px] glam-bolt glam-bolt-b"
          viewBox="0 0 180 260"
          fill="none"
        >
          <defs>
            <linearGradient id="bolt-cyan-gold" x1="1" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00f0ff" />
              <stop offset="55%" stopColor="#ff2bd6" />
              <stop offset="100%" stopColor="#ffe853" />
            </linearGradient>
            <filter id="bolt-glow-2" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="4.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <polygon
            points="114,14 38,132 90,132 62,244 150,108 98,108"
            fill="url(#bolt-cyan-gold)"
            fillOpacity="0.2"
            stroke="url(#bolt-cyan-gold)"
            strokeWidth="2.8"
            filter="url(#bolt-glow-2)"
          />
        </svg>

        {/* Smaller sharp accent spark bolt bottom-left */}
        <svg
          className="absolute left-[18%] bottom-[9%] w-[110px] h-[150px] glam-bolt glam-bolt-c"
          viewBox="0 0 120 160"
          fill="none"
        >
          <polygon
            points="70,6 18,86 58,86 38,154 102,68 64,68"
            fill="#00f0ff"
            fillOpacity="0.16"
            stroke="#00f0ff"
            strokeWidth="2.2"
          />
        </svg>

        {/* Subtle 80's CRT horizontal scanlines */}
        <div className="absolute inset-0 glam-scanlines" />
      </div>
    );
  }

  if (theme === "osrs") {
    return (
      <div
        className="fixed inset-0 pointer-events-none select-none z-[1] overflow-hidden"
        style={{ opacity: flairOpacity }}
        aria-hidden="true"
      >
        {/* Subtle carved stone grain */}
        <div className="absolute inset-0 osrs-stone-grain" />

        {/* Classic Old School corner bracket filigree & glowing rune crest */}
        <svg
          className="absolute right-[4%] bottom-[5%] w-[260px] h-[260px] opacity-[0.14]"
          viewBox="0 0 220 220"
          fill="none"
        >
          {/* Outer carved runestone ring */}
          <circle cx="110" cy="110" r="96" stroke="#d4af37" strokeWidth="3" strokeDasharray="10 6" />
          <circle cx="110" cy="110" r="78" stroke="#8a7048" strokeWidth="2" />
          {/* Classic crossed-sword / shield rune silhouette */}
          <path
            d="M110 38 L156 58 V112 C156 146 136 172 110 184 C84 172 64 146 64 112 V58 Z"
            stroke="#f4cc52"
            strokeWidth="3.5"
            fill="#5c4828"
            fillOpacity="0.28"
          />
          <path d="M110 56 V164 M84 96 H136" stroke="#ffff00" strokeWidth="4" strokeLinecap="square" />
        </svg>

        {/* Warm torchlight corner vignette */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse at top left, rgba(255, 196, 72, 0.09), transparent 45%), radial-gradient(ellipse at bottom right, rgba(255, 152, 31, 0.08), transparent 48%)",
          }}
        />
      </div>
    );
  }

  if (theme === "glass") {
    return (
      <div
        className="fixed inset-0 pointer-events-none select-none z-[1] overflow-hidden"
        style={{ opacity: flairOpacity }}
        aria-hidden="true"
      >
        {/* Specular top-edge liquid glass highlight */}
        <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/55 to-transparent" />
        {/* Soft prismatic ice refraction blobs */}
        <div
          className="absolute -top-24 -left-24 w-[420px] h-[420px] rounded-full blur-3xl opacity-30"
          style={{ background: "radial-gradient(circle, rgba(125,211,252,0.55), transparent 65%)" }}
        />
        <div
          className="absolute -bottom-28 -right-20 w-[460px] h-[460px] rounded-full blur-3xl opacity-25"
          style={{ background: "radial-gradient(circle, rgba(167,139,250,0.45), transparent 65%)" }}
        />
        {/* Crisp diagonal glass glint */}
        <div
          className="absolute inset-0 opacity-[0.07]"
          style={{
            background:
              "linear-gradient(125deg, transparent 22%, rgba(255,255,255,0.8) 32%, transparent 40%, transparent 68%, rgba(186,230,253,0.7) 74%, transparent 82%)",
          }}
        />
      </div>
    );
  }

  if (theme === "light") {
    return (
      <div
        className="fixed inset-0 pointer-events-none select-none z-[1] overflow-hidden"
        style={{ opacity: flairOpacity }}
        aria-hidden="true"
      >
        {/* Warm daylight sunbeam from upper-right */}
        <div
          className="absolute -top-20 right-[-8%] w-[560px] h-[560px] rounded-full blur-3xl opacity-45"
          style={{ background: "radial-gradient(circle, rgba(254,243,199,0.9), rgba(253,230,138,0.25) 45%, transparent 72%)" }}
        />
        <div
          className="absolute bottom-[-18%] left-[-6%] w-[460px] h-[460px] rounded-full blur-3xl opacity-35"
          style={{ background: "radial-gradient(circle, rgba(224,242,254,0.75), transparent 70%)" }}
        />
      </div>
    );
  }

  // Dark: subtle Dragonwilds obsidian forge-ember aura
  return (
    <div
      className="fixed inset-0 pointer-events-none select-none z-[1] overflow-hidden"
      style={{ opacity: flairOpacity }}
      aria-hidden="true"
    >
      <div
        className="absolute -bottom-24 right-[8%] w-[420px] h-[280px] rounded-full blur-3xl opacity-30"
        style={{ background: "radial-gradient(circle, rgba(245,158,11,0.22), rgba(234,88,12,0.08) 50%, transparent 72%)" }}
      />
    </div>
  );
}
