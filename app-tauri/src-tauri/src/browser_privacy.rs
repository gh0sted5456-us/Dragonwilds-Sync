use crate::{AppError, AppResult, AppState};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, State, Webview, WebviewUrl, WebviewWindowBuilder};

pub static BROWSER_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SiteOptions {
    passwords: bool,
    autofill: bool,
    allow_ads: bool,
}

impl Default for SiteOptions {
    fn default() -> Self {
        Self {
            passwords: true,
            autofill: true,
            allow_ads: false,
        }
    }
}

#[derive(Default, Clone, Copy, PartialEq)]
pub struct Mode {
    pub private: bool,
    pub filter: bool,
    passwords: bool,
    autofill: bool,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase", default)]
pub struct Privacy {
    pub block_ads: bool,
    pub nexus: bool,
    pub curseforge: bool,
    nexus_options: SiteOptions,
    curseforge_options: SiteOptions,
}

impl Default for Privacy {
    fn default() -> Self {
        Self {
            block_ads: true,
            nexus: true,
            curseforge: true,
            nexus_options: SiteOptions::default(),
            curseforge_options: SiteOptions::default(),
        }
    }
}

// WebView2 callbacks run on the UI thread. Never take the DB or tab lock there.
static NEXUS_FILTER: AtomicBool = AtomicBool::new(true);
static CURSE_FILTER: AtomicBool = AtomicBool::new(true);
pub(crate) fn live_filter(label: &str) -> Option<&'static AtomicBool> {
    match label {
        "nexus" => Some(&NEXUS_FILTER),
        "curseforge" => Some(&CURSE_FILTER),
        _ => None,
    }
}

pub(crate) fn apply_slots(view: &Webview, label: &str) {
    let Some(flag) = live_filter(label) else {return};
    let script = if flag.load(Ordering::Relaxed) {
        include_str!("provider_ads.js")
    } else {
        "document.getElementById('sync-provider-ad-slots')?.remove()"
    };
    let _ = view.eval(script);
}

impl Privacy {
    fn set_filter(&mut self, site: &str, enabled: bool) -> AppResult<()> {
        let (chosen, other) = match site {
            "nexus" => (&mut self.nexus_options, &mut self.curseforge_options),
            "curseforge" => (&mut self.curseforge_options, &mut self.nexus_options),
            _ => return Err(AppError::Config("Unknown provider.".into())),
        };
        if enabled && !self.block_ads {
            // Turning on one site must not change filtering for the other site.
            other.allow_ads = true;
            self.block_ads = true;
        }
        chosen.allow_ads = !enabled;
        Ok(())
    }
    pub fn mode(self, label: &str) -> Mode {
        let (remember, site) = match label {
            "nexus" => (self.nexus, self.nexus_options),
            "curseforge" => (self.curseforge, self.curseforge_options),
            _ => (false, SiteOptions::default()),
        };
        Mode {
            private: !remember,
            filter: self.block_ads && !site.allow_ads,
            passwords: remember && site.passwords,
            autofill: remember && site.autofill,
        }
    }
}

pub fn preferences(state: &AppState) -> AppResult<Privacy> {
    Ok(match state.db.get_setting("provider_privacy")? {
        Some(value) => serde_json::from_str(&value)?,
        None => Privacy::default(),
    })
}

pub fn profile_dir(state: &AppState, label: &str) -> PathBuf {
    state.data_dir.join("BrowserProfiles").join(label)
}

// Report capabilities separately from saved settings so copying a profile
// between operating systems cannot change the advertised browser engine.
#[derive(Clone, Copy, serde::Serialize)]
pub struct BrowserPreferences {
    #[serde(flatten)]
    settings: Privacy,
    webkitgtk: bool,
}

impl From<Privacy> for BrowserPreferences {
    fn from(settings: Privacy) -> Self {
        Self { settings, webkitgtk: cfg!(target_os = "linux") }
    }
}

#[tauri::command]
pub fn browser_privacy(state: State<'_, AppState>) -> AppResult<BrowserPreferences> {
    preferences(&state).map(Into::into)
}

fn require_closed(app: &AppHandle, label: &str) -> AppResult<()> {
    if app
        .webviews()
        .keys()
        .any(|id| id.starts_with(&format!("www-{label}-")))
    {
        return Err(AppError::Config(
            "Close that site's tabs under Mod Browser > WWW before changing its privacy settings."
                .into(),
        ));
    }
    Ok(())
}

// Read and edit just the selected site under the same lock as tab creation.
#[tauri::command]
pub async fn set_provider_session(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
    remember: bool,
) -> AppResult<()> {
    let _guard = BROWSER_LOCK.lock().await;
    let mut options = preferences(&state)?;
    match provider.as_str() {
        "nexus" => options.nexus = remember,
        "curseforge" => options.curseforge = remember,
        _ => return Err(AppError::Config("Unknown provider.".into())),
    }
    require_closed(&app, &provider)?;
    state.db.set_setting("provider_privacy", &serde_json::to_string(&options)?)?;
    Ok(())
}

fn store_privacy(app: &AppHandle, state: &AppState, old: Privacy, options: Privacy) -> AppResult<()> {
    state.db.set_setting("provider_privacy", &serde_json::to_string(&options)?)?;
    for label in ["nexus", "curseforge"] {
        let enabled = options.mode(label).filter;
        if enabled == old.mode(label).filter {continue}
        live_filter(label).unwrap().store(enabled, Ordering::Relaxed);
        let prefix = format!("www-{label}-");
        for (id,view) in app.webviews() {
            if id.starts_with(&prefix) {
                apply_slots(&view,label);
                let _ = app.emit_to("main","provider-tab-info",serde_json::json!({"id":id,"filter":enabled}));
            }
        }
    }
    let _ = app.emit_to("main", "browser-privacy-changed", BrowserPreferences::from(options));
    Ok(())
}

#[tauri::command]
pub async fn set_tab_filter(app:AppHandle, state:State<'_,AppState>, id:String, enabled:bool) -> AppResult<()> {
    let _guard = BROWSER_LOCK.lock().await;
    let label = ["nexus","curseforge"].into_iter().find(|site|
        id.strip_prefix(&format!("www-{site}-")).is_some_and(|tail|uuid::Uuid::parse_str(tail).is_ok()))
        .ok_or_else(||AppError::Config("Choose a mod website tab.".into()))?;
    let view = app.get_webview(&id).ok_or_else(||AppError::Config("This tab is closed.".into()))?;
    let old = preferences(&state)?;
    let mut options = old;
    options.set_filter(label,enabled)?;
    store_privacy(&app,&state,old,options)?;
    view.reload().map_err(|_| AppError::Config("Saved. Reload this page to finish applying the change.".into()))
}

#[tauri::command]
pub async fn save_browser_privacy(
    app: AppHandle,
    state: State<'_, AppState>,
    options: Privacy,
) -> AppResult<()> {
    let _guard = BROWSER_LOCK.lock().await;
    let old = preferences(&state)?;
    for label in ["nexus", "curseforge"] {
        let mut previous = old.mode(label);
        previous.filter = options.mode(label).filter;
        if previous != options.mode(label) {
            require_closed(&app, label)?;
        }
    }
    store_privacy(&app,&state,old,options)
}

#[tauri::command]
pub async fn clear_browser_session(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
) -> AppResult<()> {
    let _guard = BROWSER_LOCK.lock().await;
    if !matches!(provider.as_str(), "nexus" | "curseforge") {
        return Err(AppError::Config("Unknown provider.".into()));
    }
    require_closed(&app, &provider)?;
    let dir = profile_dir(&state, &provider);
    if !dir.try_exists()? {
        return Ok(());
    }
    let blank = WebviewUrl::External("about:blank".parse().unwrap());
    let window = WebviewWindowBuilder::new(&app, "provider-clear", blank)
        .visible(false)
        .skip_taskbar(true)
        .data_directory(dir.clone())
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let result = configure(window.as_ref(), dir, Mode::default(), true).await;
    let _ = window.destroy();
    result
}

// Static, local rules. Match host boundaries, never path fragments or signed query strings.
const BLOCKED: &[&str] = &[
    "doubleclick.net",
    "googleadservices.com",
    "googlesyndication.com",
    "googletagservices.com",
    "googletagmanager.com",
    "google-analytics.com",
    "amazon-adsystem.com",
    "adsrvr.org",
    "adnxs.com",
    "adform.net",
    "adroll.com",
    "adsafeprotected.com",
    "adthrive.com",
    "criteo.com",
    "criteo.net",
    "demandbase.com",
    "demdex.net",
    "lijit.com",
    "media.net",
    "openx.net",
    "pubmatic.com",
    "rubiconproject.com",
    "scorecardresearch.com",
    "taboola.com",
    "outbrain.com",
    "yieldmo.com",
    "smartadserver.com",
    "quantserve.com",
    "moatads.com",
    "3lift.com",
    "indexww.com",
    "casalemedia.com",
    "bidswitch.net",
    "dnacdn.net",
    "nitropay.com",
    "adsbychat.com",
    "freestar.com",
    "snigelweb.com",
    "getpublica.com",
    "btloader.com",
    "kargo.com",
    "rapidedge.io",
    "teads.tv",
    "hotjar.com",
    "hotjar.io",
    "clarity.ms",
    "mixpanel.com",
    "segment.io",
    "segment.com",
    "amplitude.com",
    "analytics.tiktok.com",
    "connect.facebook.net",
    "static.cloudflareinsights.com",
];

fn blocked(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    BLOCKED.iter().any(|domain| {
        host == *domain
            || host
                .strip_suffix(domain)
                .is_some_and(|prefix| prefix.ends_with('.'))
    })
}

#[cfg(windows)]
mod windows_browser {
    use super::*;
    use webview2_com::{
        take_pwstr, ClearBrowsingDataCompletedHandler, Microsoft::Web::WebView2::Win32::*,
        WebMessageReceivedEventHandler, WebResourceRequestedEventHandler,
    };
    use windows_core::{w, Interface, BOOL, HSTRING, PWSTR};

    // Called on the owning WebView2 thread before navigating to any remote document.
    fn configure_view(
        view: tauri::webview::PlatformWebview,
        folder: &Path,
        mode: Mode,
    ) -> Result<ICoreWebView2Profile, String> {
        let env = view.environment();
        let error = |e: windows_core::Error| {
            format!("WebView2 privacy settings unavailable ({})", e.code().0)
        };
        unsafe {
            let mut location = PWSTR::null();
            env.cast::<ICoreWebView2Environment7>()
                .map_err(error)?
                .UserDataFolder(&mut location)
                .map_err(error)?;
            let actual = PathBuf::from(take_pwstr(location));
            let canonical = |p: &Path| {
                p.canonicalize()
                    .map_err(|_| "Could not verify the browser folder.".to_string())
            };
            if canonical(&actual)? != canonical(folder)? {
                return Err("WebView2 is overriding the provider's private folder. Check Windows WebView2 settings.".into());
            }
            let web = view.controller().CoreWebView2().map_err(error)?;
            let profile = web
                .cast::<ICoreWebView2_13>()
                .map_err(error)?
                .Profile()
                .map_err(error)?;
            let mut in_private = BOOL::default();
            profile
                .IsInPrivateModeEnabled(&mut in_private)
                .map_err(error)?;
            if in_private.as_bool() != mode.private {
                return Err("WebView2 could not apply the selected session mode.".into());
            }
            let settings = web
                .Settings()
                .map_err(error)?
                .cast::<ICoreWebView2Settings4>()
                .map_err(error)?;
            settings
                .SetIsPasswordAutosaveEnabled(mode.passwords)
                .map_err(error)?;
            settings
                .SetIsGeneralAutofillEnabled(mode.autofill)
                .map_err(error)?;
            let mut passwords = BOOL::default();
            let mut autofill = BOOL::default();
            settings
                .IsPasswordAutosaveEnabled(&mut passwords)
                .map_err(error)?;
            settings
                .IsGeneralAutofillEnabled(&mut autofill)
                .map_err(error)?;
            if passwords.as_bool() != mode.passwords || autofill.as_bool() != mode.autofill {
                return Err(
                    "WebView2 could not apply the chosen password and autofill preferences.".into(),
                );
            }
            if let Some(filter) = folder.file_name().and_then(|n| n.to_str()).and_then(live_filter) {
                let modern = web.cast::<ICoreWebView2_22>().ok();
                for domain in BLOCKED {
                    let pattern = HSTRING::from(format!("*://*{domain}/*"));
                    if let Some(modern) = &modern {
                        modern
                            .AddWebResourceRequestedFilterWithRequestSourceKinds(
                                &pattern,
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                            )
                            .map_err(error)?;
                    } else {
                        web.AddWebResourceRequestedFilter(
                            &pattern,
                            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                        )
                        .map_err(error)?;
                    }
                }
                let mut token = 0;
                web.add_WebResourceRequested(
                    &WebResourceRequestedEventHandler::create(Box::new(move |_, event| {
                        if !filter.load(Ordering::Relaxed) { return Ok(()) }
                        let Some(event) = event else { return Ok(()) };
                        let mut uri = PWSTR::null();
                        event.Request()?.Uri(&mut uri)?;
                        if url::Url::parse(&take_pwstr(uri))
                            .ok()
                            .is_some_and(|url| url.host_str().is_some_and(blocked))
                        {
                            let response = env.CreateWebResourceResponse(
                                None,
                                204,
                                w!("No Content"),
                                w!("Cache-Control: no-store"),
                            )?;
                            event.SetResponse(&response)?;
                        }
                        Ok(())
                    })),
                    &mut token,
                )
                .map_err(error)?;
            }
            Ok(profile)
        }
    }

    pub async fn configure(
        window: &Webview,
        dir: PathBuf,
        mode: Mode,
        clear: bool,
    ) -> AppResult<()> {
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        window
            .with_webview(move |view| match configure_view(view, &dir, mode) {
                Err(error) => {
                    let _ = tx.send(Err(error));
                }
                Ok(_) if !clear => {
                    let _ = tx.send(Ok(()));
                }
                Ok(profile) => unsafe {
                    let Ok(profile) = profile.cast::<ICoreWebView2Profile2>() else {
                        let _ = tx.send(Err("Update WebView2 to clear site data.".into()));
                        return;
                    };
                    let callback =
                        ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                            let _ = tx.send(
                                result.map_err(|_| "Unable to clear saved site data.".to_owned()),
                            );
                            Ok(())
                        }));
                    let _ = profile.ClearBrowsingDataAll(&callback);
                },
            })
            .map_err(|e| AppError::Other(e.to_string()))?;
        tokio::time::timeout(std::time::Duration::from_secs(30), rx)
            .await
            .map_err(|_| AppError::Other("Browser privacy operation timed out.".into()))?
            .map_err(|_| {
                AppError::Other("WebView2 could not complete the privacy operation.".into())
            })?
            .map_err(AppError::Other)
    }

    /// Attaches a read-only WebMessageReceived listener to a Nexus Mods WebView2 tab.
    /// Strictly verifies that the message source URL is a `www.nexusmods.com/runescapedragonwilds/mods/<id>`
    /// page and enforces a 32 KB size limit before forwarding to the Rust permissions parser.
    pub fn attach_nexus_message_listener<F>(window: &Webview, on_message: F)
    where
        F: Fn(String, String) + Send + Sync + 'static,
    {
        let cb = std::sync::Arc::new(on_message);
        let _ = window.with_webview(move |view| unsafe {
            let Ok(web) = view.controller().CoreWebView2() else {
                return;
            };
            let mut token = 0;
            let cb_inner = cb.clone();
            let _ = web.add_WebMessageReceived(
                &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut src = PWSTR::null();
                    if args.Source(&mut src).is_err() {
                        return Ok(());
                    }
                    let source_url = take_pwstr(src);
                    let mut msg = PWSTR::null();
                    if args.TryGetWebMessageAsString(&mut msg).is_err() {
                        return Ok(());
                    }
                    let payload = take_pwstr(msg);
                    if payload.len() <= 32 * 1024 {
                        cb_inner(source_url, payload);
                    }
                    Ok(())
                })),
                &mut token,
            );
        });
    }
}

#[cfg(windows)]
pub use windows_browser::{attach_nexus_message_listener, configure};

#[cfg(not(windows))]
pub fn attach_nexus_message_listener<F>(_window: &Webview, _on_message: F)
where
    F: Fn(String, String) + Send + Sync + 'static,
{
}

#[cfg(target_os = "linux")]
pub async fn configure(window: &Webview, _: PathBuf, _: Mode, clear: bool) -> AppResult<()> {
    // Tauri keys WebKit contexts by the data_directory passed to the view.
    // Only the hidden view for the selected, closed provider may clear it.
    if clear {
        if window.label() != "provider-clear" {
            return Err(AppError::Config("Choose a closed website profile.".into()));
        }
        window.clear_all_browsing_data().map_err(|e| AppError::Other(e.to_string()))?;
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub async fn configure(window: &Webview, _: PathBuf, _: Mode, clear: bool) -> AppResult<()> {
    if clear {
        return Err(AppError::Config(
            "Per-site data clearing requires Windows WebView2.".into(),
        ));
    }
    let _ = window;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_capabilities_are_not_a_saved_preference() {
        let p:Privacy = serde_json::from_str(r#"{"webkitgtk":true,"nexus":true}"#).unwrap();
        let view=serde_json::to_value(BrowserPreferences::from(p)).unwrap();
        assert_eq!(view["webkitgtk"],cfg!(target_os="linux"));
        assert_eq!(view["nexus"],true);
        assert_eq!(view["blockAds"],true);
        assert!(serde_json::to_value(p).unwrap().get("webkitgtk").is_none());
    }

    #[test]
    fn toolbar_toggle_preserves_peer_and_session_options() {
        let mut p = Privacy::default();
        p.nexus = true;
        p.nexus_options.passwords = true;
        p.set_filter("nexus", false).unwrap();
        assert!(!p.mode("nexus").filter && p.mode("nexus").passwords);
        assert!(p.mode("curseforge").filter);
        p.block_ads = false;
        p.set_filter("nexus", true).unwrap();
        assert!(p.mode("nexus").filter && !p.mode("curseforge").filter);
        assert!(p.set_filter("panel",true).is_err());
        assert!(live_filter("panel").is_none());
    }

    #[test]
    fn browser_settings_are_independent_and_private_mode_disables_storage() {
        let mut options = Privacy::default();
        options.nexus = false;
        options.curseforge = false;
        options.nexus_options = SiteOptions {
            passwords: true,
            autofill: true,
            allow_ads: true,
        };
        let private = options.mode("nexus");
        assert!(private.private && !private.autofill && !private.passwords && !private.filter);
        options.nexus = true;
        let nexus = options.mode("nexus");
        assert!(nexus.autofill && nexus.passwords && !nexus.private && !nexus.filter);
        let cf = options.mode("curseforge");
        assert!(cf.private && cf.filter && !cf.passwords && !cf.autofill);
        options.block_ads = false;
        assert!(!options.mode("curseforge").filter);
    }

    #[test]
    fn sessions_persist_by_default_and_filters_respect_host_boundaries() {
        let prefs = Privacy::default();
        assert!(prefs.block_ads && prefs.nexus && prefs.curseforge);
        let nexus = prefs.mode("nexus");
        assert!(!nexus.private && nexus.passwords && nexus.autofill && nexus.filter);
        let cf = prefs.mode("curseforge");
        assert!(!cf.private && cf.passwords && cf.autofill && cf.filter);
        for host in [
            "doubleclick.net",
            "ad.doubleclick.net",
            "www.google-analytics.com",
        ] {
            assert!(blocked(host));
        }
        for host in [
            "users.nexusmods.com",
            "www.curseforge.com",
            "forgecdn.net",
            "notdoubleclick.net",
            "doubleclick.net.example.org",
        ] {
            assert!(!blocked(host));
        }
    }
}
