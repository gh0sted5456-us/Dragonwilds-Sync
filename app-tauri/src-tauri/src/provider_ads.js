// Collapse empty ad slots on the two catalogs. Leave account and download controls alone.
(() => {
  if (!["www.curseforge.com", "curseforge.com", "www.nexusmods.com", "nexusmods.com"].includes(location.hostname)) return;
  function hideSlots() {
    if (document.getElementById("sync-provider-ad-slots")) return;
    const style = document.createElement("style");
    style.id = "sync-provider-ad-slots";
    style.textContent = `
      [id^="div-gpt-ad-"], [id^="google_ads_iframe_"], [data-ad-slot], [data-ad-unit],
      .adsbygoogle, .ad-slot, .ad-banner, .advertisement, .advertisement-container,
      iframe[src*=".doubleclick.net/"], iframe[src*=".googlesyndication.com/"] {
        display: none !important;
      }
    `;
    document.head?.appendChild(style);
  }
  if (document.head) hideSlots();
  else document.addEventListener("DOMContentLoaded", hideSlots, {once: true});
})();
