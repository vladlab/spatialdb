//! The drop HELPER — a small native window files are dropped on (HELPER-BRIEF.md).
//!
//! The web app in a browser cannot learn a dropped file's path. This window can: a
//! drop here is classified and probed HERE, with the same code the desktop client
//! uses (`tools/`), and what was found is PUSHED to the server, where it waits in
//! its owner's Incoming tray (src/contract/incoming.ts) until they drop the
//! placeholder onto a canvas, a grid or a record in the web app.
//!
//! The rules, which are the point of the design:
//!
//! 1. **One direction.** The helper sends; nothing can ask it for anything. It opens
//!    no port. A reply is read for its status and, when that is not 2xx, for an
//!    `error` sentence to show — and for nothing else. (The one reply with content
//!    is the sign-in's: the token.) The server cannot name a path, a program or an
//!    argument to it, because there is no message in which to do so.
//!
//! 2. **Read-only.** Nothing here writes, renames or deletes anything outside the
//!    helper's own config directory. What leaves is DERIVED: the classifier's unit
//!    and ffprobe's fields. Never a byte of a file's contents.
//!
//! 3. **Fixed programs.** ffprobe, with arguments built in `tools/probe.rs`.
//!
//! 4. **Paths come from the person.** Only what was dropped on THIS window is read
//!    (`Allowed`, lib.rs rule 3). The bundled page never handles a path at all: the
//!    drop is taken here, in Rust, from the native event.
//!
//! 5. **The token goes to one place.** It is stored with the server it was issued
//!    by, sent only to that origin, and never follows a redirect.
//!
//! The window loads a BUNDLED page (`setup/helper.html`), never a remote one: it
//! shows the sign-in form and the list of what was dropped. Its commands are
//! granted to the `helper` window only (`capabilities/helper.json`), and the
//! desktop client's binary does not register them at all.

use crate::{tools, Allowed};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{fs, path::PathBuf, sync::{mpsc, Mutex}, time::Duration};
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const VERSION: &str = env!("CARGO_PKG_VERSION");
/// How much of a refusal is read: an error sentence, not a document.
const REPLY_MAX: u64 = 64 * 1024;
/// The window's list is a log of this session's drops, not an archive.
const LIST_MAX: usize = 500;

/* ── who the helper is signed in as ───────────────────────────────────────── */

/// What sign-in leaves on disk: the token, the server that issued it, and whose it
/// is (for the window's "signed in as"). The password is never kept.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Account { pub server: String, pub token: String, pub name: String, pub email: String }

fn account_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("helper"))
}

/// Readable by this user only (0600 on Unix): the token in it can add to a tray.
fn write_private(path: &std::path::Path, text: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::{io::Write, os::unix::fs::{OpenOptionsExt, PermissionsExt}};
        let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path).map_err(|e| e.to_string())?;
        // `mode` only applies when the file is created: an existing one keeps its bits.
        f.set_permissions(fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())
    }
    #[cfg(not(unix))]
    { fs::write(path, text).map_err(|e| e.to_string()) }
}

/// The stored account — but only for the server it was issued by. Point the helper
/// at another server and it is signed out, so a token is never offered elsewhere.
fn account_for(stored: Option<Account>, server: Option<&url::Url>) -> Option<Account> {
    let (a, s) = (stored?, server?);
    let issued = url::Url::parse(&a.server).ok()?;
    (issued.origin() == s.origin()).then_some(a)
}

fn load_account(app: &AppHandle) -> Option<Account> {
    let stored = account_file(app).ok().and_then(|f| fs::read_to_string(f).ok()).and_then(|t| serde_json::from_str(&t).ok());
    account_for(stored, crate::configured_server(app).as_ref())
}

/* ── talking to the server ────────────────────────────────────────────────── */

fn agent() -> ureq::Agent {
    // rustls with ring (Cargo.toml says why), named once for the process. An error
    // here only means it was named already. rustls marks ring's provider deprecated
    // because it has no post-quantum key exchange; the one that does (aws-lc) needs
    // cmake and an assembler to build. A known trade, taken for the build (DESKTOP.md).
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    ureq::Agent::config_builder()
        // The SYSTEM trust store: a house CA (Caddy's internal one) is trusted exactly
        // when the machine trusts it. There is no switch here to skip verification.
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::Rustls).root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
        // A redirect is never followed: the token must not travel to wherever a reply points.
        .max_redirects(0)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(60)))
        .user_agent(format!("spatialdb-helper/{VERSION}"))
        .build()
        .new_agent()
}

/// Why a request did not go through: a sentence for the window, and whether the
/// server no longer knows this helper (its token was revoked: sign in again).
#[derive(Debug, Clone, PartialEq)]
pub struct Refused { pub sentence: String, pub signed_out: bool }

/// The `error` sentence of a refusal, or a plain one naming the status.
fn sentence_of(status: u16, body: &str) -> String {
    serde_json::from_str::<Value>(body).ok()
        .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| match status {
            301..=308 => "the server answered with a redirect, which the helper does not follow — check the server address".into(),
            _ => format!("the server answered {status}"),
        })
}

fn unreachable(server: &str, e: ureq::Error) -> String { format!("could not reach {server} — {e}") }

/// POST one JSON body to one of the helper's routes. Ok on 2xx; the reply's body is
/// not read then. This is the only place the token is sent from.
fn send(agent: &ureq::Agent, account: &Account, route: &str, body: &Value) -> Result<(), Refused> {
    let url = format!("{}{route}", account.server);
    let mut res = agent.post(&url).header("Authorization", format!("Bearer {}", account.token)).send_json(body)
        .map_err(|e| Refused { sentence: unreachable(&account.server, e), signed_out: false })?;
    let status = res.status().as_u16();
    if (200..300).contains(&status) { return Ok(()); }
    let text = res.body_mut().with_config().limit(REPLY_MAX).read_to_string().unwrap_or_default();
    Err(Refused { sentence: sentence_of(status, &text), signed_out: status == 401 })
}

/// Sign in: the owner's email and password go ONCE to `/api/auth/helper` (the login
/// form's own checks, API.md) and are forgotten; the answer is a token that can add
/// to that person's tray and do nothing else.
fn sign_in(agent: &ureq::Agent, server: &url::Url, email: &str, password: &str, host: &str) -> Result<Account, String> {
    let url = format!("{server}api/auth/helper");
    let mut res = agent.post(&url).send_json(json!({ "email": email, "password": password, "host": host }))
        .map_err(|e| unreachable(server.as_str(), e))?;
    let status = res.status().as_u16();
    let text = res.body_mut().with_config().limit(REPLY_MAX).read_to_string().unwrap_or_default();
    if !(200..300).contains(&status) { return Err(sentence_of(status, &text)); }
    let v: Value = serde_json::from_str(&text).map_err(|_| format!("{server} did not answer like a spatialdb server — is it up to date?"))?;
    let token = v["token"].as_str().filter(|t| !t.is_empty()).ok_or_else(|| format!("{server} did not answer like a spatialdb server — is it up to date?"))?;
    Ok(Account {
        server: server.to_string(), token: token.to_string(),
        name: v["user"]["name"].as_str().unwrap_or("").to_string(), email: v["user"]["email"].as_str().unwrap_or(email).to_string(),
    })
}

/* ── a drop ───────────────────────────────────────────────────────────────── */

/// One dropped thing, as the window lists it.
#[derive(Serialize, Clone, Debug)]
pub struct Entry {
    pub id: String,
    pub name: String,
    /// "file · 1.2 GB", "sequence · 240 files · 3.1 GB"
    pub detail: String,
    /// reading (ffprobe is running) | sent | failed
    pub state: &'static str,
    /// What is running, or why it failed.
    pub note: Option<String>,
    /// The item as last built, kept to send again after a failure. Not shown.
    #[serde(skip)]
    pub item: Value,
}

fn bytes(n: u64) -> String {
    const U: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let (mut v, mut i) = (n as f64, 0);
    while v >= 1024.0 && i < U.len() - 1 { v /= 1024.0; i += 1; }
    if i == 0 { format!("{n} B") } else { format!("{v:.1} {}", U[i]) }
}

fn detail_of(u: &tools::classify::Unit) -> String {
    let kind = u.kind.replace('_', " ");
    if u.file_count > 1 { format!("{kind} · {} files · {}", u.file_count, bytes(u.total_size)) } else { format!("{kind} · {}", bytes(u.total_size)) }
}

/// Is there anything for ffprobe to say about this? The helper knows no table and
/// no recipe (the page applies those at the drop), so it probes whatever ffprobe
/// can read — picture, sound, and a sequence's first frame — and nothing else.
pub fn wants_probe(u: &tools::classify::Unit) -> bool {
    matches!(u.media.as_str(), "video" | "audio" | "image") && (u.probe_target.is_some() || u.kind == "channel_set")
}

/// An IncomingItem (src/contract/incoming.ts), exactly.
pub fn item_json(id: &str, unit: &tools::classify::Unit, outputs: &Map<String, Value>, errors: &Map<String, Value>, progress: Option<&str>, host: &str) -> Value {
    json!({
        "id": id, "kind": "file", "unit": unit,
        "outputs": outputs, "errors": errors,
        // ffprobe says nothing until it is done: no fraction to give (the bar shows work, not a number).
        "progress": progress.map(|label| json!({ "label": label, "fraction": null })),
        "host": host, "helper": VERSION,
    })
}

/// Everything a drop does, with no window in it (so it can be tested against a real
/// server): classify at once, send every item at once with its bar running, then
/// ffprobe file by file and send each one again, whole. QUICK WORK FOR ALL FILES
/// BEFORE ANY SLOW WORK (the owner, Nov 10): twenty files are in the tray in a
/// moment, and none waits behind another's probe to appear.
///
/// `report` is told each entry as it changes. Returns the first refusal that means
/// the helper is no longer signed in, when there was one.
pub fn run_drop(agent: &ureq::Agent, account: &Account, allowed: &Allowed, roots: &[PathBuf], host: &str, report: &mut dyn FnMut(Entry)) -> Result<usize, Refused> {
    let units = tools::classify::classify(roots);
    // What a drop IMPLIES is readable too: the other frames of a sequence when one was dropped (lib.rs `classify`).
    for u in &units { if u.kind == "sequence" { allowed.add(&u.members.iter().map(PathBuf::from).collect::<Vec<_>>()); } }

    let mut work = Vec::new();
    for unit in units {
        let id = uuid::Uuid::new_v4().to_string();
        let probing = wants_probe(&unit) && allowed.check_unit(&unit).is_ok();
        let item = item_json(&id, &unit, &Map::new(), &Map::new(), probing.then_some("ffprobe"), host);
        let mut entry = Entry { id: id.clone(), name: unit.name.clone(), detail: detail_of(&unit), state: if probing { "reading" } else { "sent" }, note: probing.then(|| "ffprobe".to_string()), item };
        match send(agent, account, "api/helper/incoming", &entry.item) {
            Ok(()) => {}
            Err(r) if r.signed_out => { entry.state = "failed"; entry.note = Some(r.sentence.clone()); report(entry); return Err(r); }
            // Not sent — but a file still to be probed gets a second chance below, whole.
            Err(r) => { if !probing { entry.state = "failed"; } entry.note = Some(r.sentence); }
        }
        report(entry.clone());
        if probing { work.push((entry, unit)); }
    }
    let n = work.len();

    for (mut entry, unit) in work {
        let (mut outputs, mut errors) = (Map::new(), Map::new());
        match tools::probe::probe(&unit) {
            Ok(p) => { outputs.insert("ffprobe".into(), Value::Object(p.outputs)); }
            Err(e) => { errors.insert("ffprobe".into(), Value::String(e)); }
        }
        entry.item = item_json(&entry.id, &unit, &outputs, &errors, None, host);
        match send(agent, account, "api/helper/incoming", &entry.item) {
            Ok(()) => { entry.state = "sent"; entry.note = errors.get("ffprobe").and_then(Value::as_str).map(str::to_string); }
            Err(r) => { entry.state = "failed"; entry.note = Some(r.sentence.clone()); if r.signed_out { report(entry); return Err(r); } }
        }
        report(entry);
    }
    Ok(n)
}

/* ── the window ───────────────────────────────────────────────────────────── */

enum Job { Drop(Vec<PathBuf>), Resend }

pub struct Helper {
    account: Mutex<Option<Account>>,
    entries: Mutex<Vec<Entry>>,
    /// One line above the list: why the last drop did nothing, or that the helper was signed out.
    notice: Mutex<Option<String>>,
    dragging: Mutex<bool>,
    jobs: Mutex<mpsc::Sender<Job>>,
}

#[derive(Serialize, Clone)]
pub struct Snapshot {
    version: &'static str,
    host: String,
    /// The configured server, when there is one.
    server: Option<String>,
    /// It is plain http: the password and the token travel unencrypted. Said in the window.
    insecure: bool,
    /// The server came from `SPATIALDB_URL`, so the form cannot change it.
    server_fixed: bool,
    signed_in: Option<SignedIn>,
    ffprobe: Option<String>,
    notice: Option<String>,
    dragging: bool,
    entries: Vec<Entry>,
}
#[derive(Serialize, Clone)]
pub struct SignedIn { name: String, email: String }

fn host() -> String { gethostname::gethostname().to_string_lossy().into_owned() }

fn snapshot(app: &AppHandle) -> Snapshot {
    let h = app.state::<Helper>();
    let server = crate::configured_server(app);
    let signed_in = h.account.lock().unwrap().as_ref().map(|a| SignedIn { name: a.name.clone(), email: a.email.clone() });
    let entries = h.entries.lock().unwrap().clone();
    let notice = h.notice.lock().unwrap().clone();
    let dragging = *h.dragging.lock().unwrap();
    Snapshot {
        version: VERSION, host: host(),
        insecure: server.as_ref().is_some_and(|u| u.scheme() == "http"),
        server: server.map(|u| u.to_string()),
        server_fixed: std::env::var("SPATIALDB_URL").is_ok(),
        signed_in,
        ffprobe: tools::probe::ffprobe_path().as_deref().and_then(tools::probe::version),
        notice, dragging, entries,
    }
}

fn changed(app: &AppHandle) { let _ = app.emit("helper-state", snapshot(app)); }

fn upsert(app: &AppHandle, entry: Entry) {
    {
        let h = app.state::<Helper>();
        let mut v = h.entries.lock().unwrap();
        match v.iter_mut().find(|e| e.id == entry.id) {
            Some(e) => *e = entry,
            None => { v.insert(0, entry); v.truncate(LIST_MAX); }
        }
    }
    changed(app);
}

fn set_notice(app: &AppHandle, text: Option<String>) { *app.state::<Helper>().notice.lock().unwrap() = text; changed(app); }

/// The server no longer knows this helper: forget the token, and say so.
fn signed_out(app: &AppHandle, why: &str) {
    *app.state::<Helper>().account.lock().unwrap() = None;
    if let Ok(f) = account_file(app) { let _ = fs::remove_file(f); }
    set_notice(app, Some(format!("Signed out: {why}")));
}

/// The one worker: drops are handled in the order they were made, one at a time.
fn work(app: AppHandle, jobs: mpsc::Receiver<Job>) {
    let agent = agent();
    for job in jobs {
        let Some(account) = app.state::<Helper>().account.lock().unwrap().clone() else {
            set_notice(&app, Some("Sign in first — nothing was read.".into()));
            continue;
        };
        match job {
            Job::Drop(paths) => {
                let allowed = app.state::<Allowed>();
                let roots: Vec<PathBuf> = paths.iter().filter_map(|p| allowed.check(&p.to_string_lossy()).ok()).collect();
                if roots.is_empty() { set_notice(&app, Some("Nothing readable in that drop.".into())); continue; }
                set_notice(&app, None);
                let before = app.state::<Helper>().entries.lock().unwrap().len();
                match run_drop(&agent, &account, &allowed, &roots, &host(), &mut |e| upsert(&app, e)) {
                    Err(r) => signed_out(&app, &r.sentence),
                    Ok(_) => if app.state::<Helper>().entries.lock().unwrap().len() == before { set_notice(&app, Some("Nothing droppable in that (an empty folder?).".into())); },
                }
            }
            Job::Resend => {
                let failed: Vec<Entry> = app.state::<Helper>().entries.lock().unwrap().iter().filter(|e| e.state == "failed").cloned().collect();
                for mut e in failed.into_iter().rev() {
                    match send(&agent, &account, "api/helper/incoming", &e.item) {
                        Ok(()) => { e.state = "sent"; e.note = None; upsert(&app, e); }
                        Err(r) if r.signed_out => { signed_out(&app, &r.sentence); break; }
                        Err(r) => { e.note = Some(r.sentence); upsert(&app, e); }
                    }
                }
            }
        }
    }
}

/* ── commands: the bundled page's, and only its ───────────────────────────── */

#[tauri::command]
fn helper_state(app: AppHandle) -> Snapshot { snapshot(&app) }

/// `server`: what the form holds. Ignored when `SPATIALDB_URL` fixes it; otherwise
/// remembered in the same file the desktop client uses, so the two agree.
#[tauri::command]
async fn helper_sign_in(app: AppHandle, server: String, email: String, password: String) -> Result<(), String> {
    let target = match std::env::var("SPATIALDB_URL") {
        Ok(_) => crate::configured_server(&app).ok_or("SPATIALDB_URL is set but is not a server address")?,
        Err(_) => {
            let u = crate::parse_server(server.trim())?;
            fs::write(crate::config_file(&app)?, u.as_str()).map_err(|e| e.to_string())?;
            u
        }
    };
    if email.trim().is_empty() || password.is_empty() { return Err("an email and a password, please".into()); }
    let (t, e) = (target.clone(), email.trim().to_string());
    let account = tauri::async_runtime::spawn_blocking(move || sign_in(&agent(), &t, &e, &password, &host())).await.map_err(|e| e.to_string())??;
    write_private(&account_file(&app)?, &serde_json::to_string(&account).map_err(|e| e.to_string())?)?;
    *app.state::<Helper>().account.lock().unwrap() = Some(account);
    set_notice(&app, None);
    Ok(())
}

/// Forget the token on this computer. (To stop a token that may have been copied, revoke the helper in spatialdb's Settings.)
#[tauri::command]
fn helper_sign_out(app: AppHandle) -> Result<(), String> {
    *app.state::<Helper>().account.lock().unwrap() = None;
    let f = account_file(&app)?;
    if f.exists() { fs::remove_file(f).map_err(|e| e.to_string())?; }
    set_notice(&app, None);
    Ok(())
}

/// Clear the list of what has been sent. Only the list: the tray is the web app's.
#[tauri::command]
fn helper_clear(app: AppHandle, helper: State<Helper>) {
    helper.entries.lock().unwrap().retain(|e| e.state != "sent");
    changed(&app);
}

/// Send again what did not get through (the server was away).
#[tauri::command]
fn helper_resend(helper: State<Helper>) { let _ = helper.jobs.lock().unwrap().send(Job::Resend); }

pub fn run() {
    let (tx, rx) = mpsc::channel::<Job>();
    tauri::Builder::default()
        .manage(Allowed::default())
        .manage(Helper { account: Mutex::new(None), entries: Mutex::new(Vec::new()), notice: Mutex::new(None), dragging: Mutex::new(false), jobs: Mutex::new(tx) })
        .invoke_handler(tauri::generate_handler![helper_state, helper_sign_in, helper_sign_out, helper_clear, helper_resend])
        .setup(move |app| {
            let handle = app.handle().clone();
            *handle.state::<Helper>().account.lock().unwrap() = load_account(&handle);
            let w = WebviewWindowBuilder::new(&handle, "helper", WebviewUrl::App("helper.html".into()))
                .title("spatialdb helper")
                .inner_size(380.0, 560.0)
                .min_inner_size(300.0, 320.0)
                .build()?;
            let h = handle.clone();
            // The drop is taken HERE, from the native event (a window event, for a
            // webview that fills its window — lib.rs `open_main` says why). The page
            // is told only that something is over the window, to light its target.
            w.on_window_event(move |e| {
                let WindowEvent::DragDrop(d) = e else { return };
                let helper = h.state::<Helper>();
                match d {
                    DragDropEvent::Enter { .. } => { *helper.dragging.lock().unwrap() = true; changed(&h); }
                    DragDropEvent::Leave => { *helper.dragging.lock().unwrap() = false; changed(&h); }
                    DragDropEvent::Drop { paths, .. } => {
                        *helper.dragging.lock().unwrap() = false;
                        // Signed out, a drop reads nothing and allows nothing.
                        if helper.account.lock().unwrap().is_some() { h.state::<Allowed>().add(paths); }
                        let _ = helper.jobs.lock().unwrap().send(Job::Drop(paths.clone()));
                        changed(&h);
                    }
                    _ => {}
                }
            });
            std::thread::spawn(move || work(handle, rx));
            Ok(())
        })
        .run(crate::context())
        .expect("error while running the spatialdb helper");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(kind: &str, media: &str, target: Option<&str>) -> tools::classify::Unit {
        tools::classify::Unit {
            kind: kind.into(), path: "/v/show/a.mov".into(), name: "a.mov".into(), extension: "mov".into(), media: media.into(),
            manifest: json!({ "kind": kind }), file_count: 1, total_size: 1536, modified: "2026-12-21".into(), mtime: 1766000000,
            probe_target: target.map(str::to_string), members: vec![], bundle_type: None, cpl_title: None,
        }
    }

    #[test] fn ffprobe_runs_on_what_it_can_read_and_nothing_else() {
        assert!(wants_probe(&unit("file", "video", Some("/v/show/a.mov"))));
        assert!(wants_probe(&unit("file", "audio", Some("/v/show/a.wav"))));
        assert!(wants_probe(&unit("sequence", "image", Some("/v/show/p.1001.exr"))), "a sequence's first frame");
        assert!(wants_probe(&unit("channel_set", "audio", None)), "a channel set is probed member by member");
        assert!(!wants_probe(&unit("file", "document", Some("/v/show/notes.pdf"))));
        assert!(!wants_probe(&unit("bundle", "video", None)), "an IMF has no probe target");
    }

    #[test] fn an_item_is_the_contracts_shape() {
        let u = unit("file", "video", Some("/v/show/a.mov"));
        let reading = item_json("00000000-0000-4000-8000-000000000001", &u, &Map::new(), &Map::new(), Some("ffprobe"), "color01");
        assert_eq!(reading["kind"], "file");
        assert_eq!(reading["unit"]["path"], "/v/show/a.mov");
        assert_eq!(reading["unit"]["probe_target"], "/v/show/a.mov");
        assert_eq!(reading["progress"], json!({ "label": "ffprobe", "fraction": null }));
        assert_eq!(reading["outputs"], json!({}));
        assert_eq!(reading["host"], "color01");
        let mut outputs = Map::new(); outputs.insert("ffprobe".into(), json!({ "container": "QuickTime" }));
        let whole = item_json("00000000-0000-4000-8000-000000000001", &u, &outputs, &Map::new(), None, "color01");
        assert!(whole["progress"].is_null(), "finished: no bar");
        assert_eq!(whole["outputs"]["ffprobe"]["container"], "QuickTime");
        // Nothing in an item but what the contract names.
        let mut keys: Vec<&str> = whole.as_object().unwrap().keys().map(String::as_str).collect(); keys.sort();
        assert_eq!(keys, ["errors", "helper", "host", "id", "kind", "outputs", "progress", "unit"]);
    }

    #[test] fn a_refusal_is_read_for_its_sentence_only() {
        assert_eq!(sentence_of(409, r#"{"error":"the Incoming tray is full (2000 items)"}"#), "the Incoming tray is full (2000 items)");
        assert_eq!(sentence_of(502, "<html>Bad Gateway</html>"), "the server answered 502");
        assert_eq!(sentence_of(500, r#"{"error":""}"#), "the server answered 500");
        assert!(sentence_of(302, "").contains("redirect"));
        // Whatever else a reply holds is not looked at: there is nowhere for an instruction to go.
        assert_eq!(sentence_of(400, r#"{"error":"no","run":"rm -rf /","path":"/etc/passwd"}"#), "no");
    }

    #[test] fn a_token_is_only_for_the_server_that_issued_it() {
        let a = Account { server: "https://spatialdb.example.com/".into(), token: "sdh_x".into(), name: "Ann".into(), email: "ann@example.com".into() };
        let same = url::Url::parse("https://spatialdb.example.com/").unwrap();
        let other = url::Url::parse("https://evil.example.com/").unwrap();
        let downgraded = url::Url::parse("http://spatialdb.example.com/").unwrap();
        assert_eq!(account_for(Some(a.clone()), Some(&same)), Some(a.clone()));
        assert_eq!(account_for(Some(a.clone()), Some(&other)), None, "another host: signed out");
        assert_eq!(account_for(Some(a.clone()), Some(&downgraded)), None, "the same host over plain http is another origin");
        assert_eq!(account_for(Some(a), None), None);
    }

    #[cfg(unix)]
    #[test] fn the_token_file_is_the_users_alone() {
        use std::os::unix::fs::PermissionsExt;
        let f = std::env::temp_dir().join(format!("spdb-helper-{}", std::process::id()));
        fs::write(&f, "old").unwrap();
        fs::set_permissions(&f, fs::Permissions::from_mode(0o644)).unwrap();   // an older, looser file
        write_private(&f, "{}").unwrap();
        assert_eq!(fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::read_to_string(&f).unwrap(), "{}");
        fs::remove_file(&f).unwrap();
    }

    /// Against a REAL server — run by hand:
    ///   SPATIALDB_TEST_SERVER=http://localhost:8787/ SPATIALDB_TEST_EMAIL=… SPATIALDB_TEST_PASSWORD=… \
    ///     cargo test --lib helper::tests::a_drop_reaches_the_tray -- --ignored --nocapture
    /// Signs in, "drops" two files and a folder of frames, and prints what it sent.
    /// What arrived is checked from the other side (GET /api/incoming with a session).
    #[test] #[ignore] fn a_drop_reaches_the_tray() {
        let server = crate::parse_server(&std::env::var("SPATIALDB_TEST_SERVER").expect("SPATIALDB_TEST_SERVER")).unwrap();
        let agent = agent();
        let account = sign_in(&agent, &server, &std::env::var("SPATIALDB_TEST_EMAIL").unwrap(), &std::env::var("SPATIALDB_TEST_PASSWORD").unwrap(), "testhost").expect("sign in");
        assert!(account.token.starts_with("sdh_"));
        assert!(sign_in(&agent, &server, &account.email, "not-the-password", "testhost").is_err());

        let dir = std::env::temp_dir().join(format!("spdb-helper-drop-{}", std::process::id()));
        fs::create_dir_all(dir.join("plates")).unwrap();
        fs::write(dir.join("notes.pdf"), b"%PDF").unwrap();
        fs::write(dir.join("not_really.wav"), b"RIFF").unwrap();   // ffprobe will refuse it: an error sentence, not a crash
        for n in 1001..=1003 { fs::write(dir.join("plates").join(format!("plate.{n}.exr")), b"v/1").unwrap(); }
        let mut roots = vec![dir.join("notes.pdf"), dir.join("not_really.wav"), dir.join("plates")];
        // SPATIALDB_TEST_MEDIA: a real media file, to see ffprobe's fields arrive.
        let media = std::env::var("SPATIALDB_TEST_MEDIA").ok().map(PathBuf::from);
        if let Some(m) = &media { roots.push(m.clone()); }
        let allowed = Allowed::default();
        allowed.add(&roots);
        let mut seen: Vec<Entry> = Vec::new();
        let roots: Vec<PathBuf> = roots.iter().map(|p| p.canonicalize().unwrap()).collect();
        run_drop(&agent, &account, &allowed, &roots, "testhost", &mut |e| { println!("{:<8} {:<20} {:<28} {:?}", e.state, e.name, e.detail, e.note); seen.push(e); }).expect("still signed in");
        let last = |name: &str| seen.iter().rev().find(|e| e.name == name).unwrap_or_else(|| panic!("no entry {name}")).clone();
        assert_eq!(last("notes.pdf").state, "sent");
        assert_eq!(last("not_really.wav").state, "sent", "an ffprobe failure is still sent — as an error on the item");
        assert!(last("not_really.wav").item["progress"].is_null());
        assert!(seen.iter().any(|e| e.name == "not_really.wav" && e.state == "reading"), "it was in the tray with its bar running first");
        if let Some(m) = &media {
            let e = last(&m.file_name().unwrap().to_string_lossy());
            assert_eq!(e.state, "sent");
            assert!(e.item["outputs"]["ffprobe"].is_object() && e.item["errors"].as_object().unwrap().is_empty(), "{}", e.item);
        }
        // A token the server does not know: refused, and told to sign in again.
        let stranger = Account { token: "sdh_nobody".into(), ..account.clone() };
        let r = send(&agent, &stranger, "api/helper/incoming", &last("notes.pdf").item).unwrap_err();
        assert!(r.signed_out, "{r:?}");
        // The token opens nothing else: the session routes are a 401 to it.
        let r = send(&agent, &account, "api/mutate", &json!({ "clientId": "x", "mutations": [] })).unwrap_err();
        assert!(r.signed_out, "{r:?}");
        fs::remove_dir_all(&dir).unwrap();
    }
}
