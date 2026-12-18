#![windows_subsystem = "windows"]

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tao::dpi::{LogicalPosition, LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Icon, WindowBuilder};
use windows_sys::Win32::Globalization::{LCMapStringEx, LCMAP_FULLWIDTH, LCMAP_LOWERCASE};
use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
use windows_sys::Win32::Storage::FileSystem::GetLogicalDrives;
use windows_sys::Win32::System::Threading::{CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, INFINITE};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use wry::http::{Request, Response};
use wry::{WebContext, WebViewBuilder};

const INDEX_HTML: &str = include_str!("../ui/index.html");
const APP_JS: &str = include_str!("../ui/app.js");
const DLG_JS: &str = include_str!("../ui/dlg.js");
const SETTINGS_HTML: &str = include_str!("../ui/settings.html");
const MANUAL_HTML: &str = include_str!("../ui/manual.html");
const MAX_FILES: usize = 1000;
const MAX_FOLDERS: usize = 10000;
const BROWSE_TTL: Duration = Duration::from_secs(180);
const COMPACT_WIDTH: f64 = 340.0;
const DRAG_ICON: &[u8] = include_bytes!("../assets/drag.png");
const REPO: &str = "okamoto-takashi2601/file-search";
const GS_URL: &str = "https://ghostscript.com/releases/gsdnld.html";

struct Entry {
    tag: String,
    name: String,
    norm: String,
    path: String,
    color: usize,
    file: Option<(u64, u64)>,
}

#[derive(Clone)]
struct Root {
    name: String,
    path: String,
    kind: String,
    enabled: bool,
}

enum UserEvent {
    Js(String),
    Title(String),
    Wide(bool),
    Drag(Vec<String>),
    DlgJs(String),
    DlgTitle(String),
    OpenDlg(String),
    CloseDlg,
    Quit,
    Focus,
}

struct Shared {
    entries: Mutex<Option<Vec<Entry>>>,
    find_seq: AtomicU64,
    roots: Mutex<Vec<Root>>,
    lang: Mutex<String>,
    update: Mutex<Option<Update>>,
    checked: AtomicBool,
    browse: Mutex<std::collections::HashMap<String, (Instant, Vec<Value>, bool)>>,
}

struct Update {
    version: String,
    url: String,
    digest: String,
}

fn w(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn normalize(s: &str) -> String {
    let s = s.replace('㈱', "");
    let src = w(&s);
    let flags = LCMAP_FULLWIDTH | LCMAP_LOWERCASE;
    unsafe {
        let n = LCMapStringEx(null(), flags, src.as_ptr(), -1, null_mut(), 0, null(), null(), 0);
        if n <= 0 {
            return s;
        }
        let mut dst = vec![0u16; n as usize];
        LCMapStringEx(null(), flags, src.as_ptr(), -1, dst.as_mut_ptr(), n, null(), null(), 0);
        String::from_utf16_lossy(&dst[..(n as usize - 1)])
    }
}

fn tokens(q: &str) -> Vec<String> {
    normalize(q).split_whitespace().map(String::from).collect()
}

const GDRIVE_DEFAULT: &str = r"G:\共有ドライブ";

fn detect_gdrive() -> Option<String> {
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| mask & (1 << i) != 0)
        .flat_map(|i| {
            let l = (b'A' + i) as char;
            [format!(r"{l}:\共有ドライブ"), format!(r"{l}:\Shared drives")]
        })
        .find(|p| Path::new(p).is_dir())
}

fn default_roots() -> Vec<Root> {
    vec![
        Root { name: "GDrive".into(), path: detect_gdrive().unwrap_or_else(|| GDRIVE_DEFAULT.into()), kind: "group".into(), enabled: true },
        Root { name: "Dropbox".into(), path: r"\\old\OLD".into(), kind: "direct".into(), enabled: true },
    ]
}

fn settings_file() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("plan-search").join("settings.json"))
}

fn roots_from_json(v: &Value) -> Vec<Root> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| {
                    let path = x["path"].as_str()?.trim().to_string();
                    if path.is_empty() {
                        return None;
                    }
                    let name = x["name"].as_str().unwrap_or("").trim();
                    let name = if name.is_empty() {
                        Path::new(&path).file_name().map_or(path.clone(), |n| n.to_string_lossy().into_owned())
                    } else {
                        name.to_string()
                    };
                    let kind = if x["kind"].as_str() == Some("group") { "group" } else { "direct" };
                    Some(Root { name, path, kind: kind.into(), enabled: x["enabled"].as_bool().unwrap_or(true) })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn roots_to_json(roots: &[Root]) -> Value {
    Value::Array(
        roots
            .iter()
            .map(|r| json!({"name": r.name, "path": r.path, "kind": r.kind, "enabled": r.enabled, "exists": Path::new(&r.path).is_dir()}))
            .collect(),
    )
}

fn load_settings() -> (Vec<Root>, String) {
    let v = settings_file()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    match v {
        Some(v) => {
            let mut roots = roots_from_json(&v["roots"]);
            if !Path::new(GDRIVE_DEFAULT).is_dir() {
                if let Some(p) = detect_gdrive() {
                    roots.iter_mut().filter(|r| r.path == GDRIVE_DEFAULT).for_each(|r| r.path = p.clone());
                }
            }
            (roots, v["lang"].as_str().unwrap_or("").to_string())
        }
        None => (default_roots(), String::new()),
    }
}

fn save_settings(roots: &[Root], lang: &str) {
    if let Some(f) = settings_file() {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(f, json!({"roots": roots_to_json(roots), "lang": lang}).to_string());
    }
}

fn subdirs(path: &Path) -> Vec<PathBuf> {
    match std::fs::read_dir(path) {
        Ok(rd) => rd.flatten().filter(|e| e.path().is_dir()).map(|e| e.path()).collect(),
        Err(_) => Vec::new(),
    }
}

fn scan(roots: &[Root]) -> Vec<Entry> {
    let mut out = Vec::new();
    for (i, r) in roots.iter().enumerate().filter(|(_, r)| r.enabled && Path::new(&r.path).is_dir()) {
        let top = subdirs(Path::new(&r.path));
        let mut dirs: Vec<PathBuf> = if r.kind == "group" {
            top.into_iter()
                .filter(|g| g.file_name().map_or(false, |n| n.to_string_lossy().contains(['～', '〜', '~'])))
                .flat_map(|g| subdirs(&g))
                .collect()
        } else {
            top
        };
        dirs.insert(0, PathBuf::from(&r.path));
        let level: Vec<PathBuf> = if r.kind == "group" {
            subdirs(Path::new(&r.path))
                .into_iter()
                .filter(|g| g.file_name().map_or(false, |n| n.to_string_lossy().contains(['～', '〜', '~'])))
                .collect()
        } else {
            vec![PathBuf::from(&r.path)]
        };
        for dir in level {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                if !e.file_type().map_or(false, |t| t.is_file()) {
                    continue;
                }
                let name = e.file_name().to_string_lossy().into_owned();
                let md = e.metadata().ok();
                let size = md.as_ref().map_or(0, |m| m.len());
                let mtime = md
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_secs());
                out.push(Entry {
                    tag: r.name.clone(),
                    norm: normalize(&name),
                    name,
                    path: e.path().to_string_lossy().into_owned(),
                    color: i % 6,
                    file: Some((size, mtime)),
                });
            }
        }
        for p in dirs {
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| r.name.clone());
            out.push(Entry {
                tag: r.name.clone(),
                norm: normalize(&name),
                name,
                path: p.to_string_lossy().into_owned(),
                color: i % 6,
                file: None,
            });
        }
    }
    out.sort_by(|a, b| (a.color, &a.name).cmp(&(b.color, &b.name)));
    out
}

fn roots_sig(roots: &[Root]) -> String {
    roots
        .iter()
        .filter(|r| r.enabled)
        .map(|r| format!("{}|{}|{}", r.name, r.path, r.kind))
        .collect::<Vec<_>>()
        .join("\n")
}

fn cache_file() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("plan-search").join("index.json"))
}

fn load_cache(sig: &str) -> Option<Vec<Entry>> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(cache_file()?).ok()?).ok()?;
    if v["sig"].as_str()? != sig {
        return None;
    }
    v["entries"]
        .as_array()?
        .iter()
        .map(|e| {
            let name = e["n"].as_str()?.to_string();
            Some(Entry {
                tag: e["t"].as_str()?.to_string(),
                norm: normalize(&name),
                name,
                path: e["p"].as_str()?.to_string(),
                color: e["c"].as_u64()? as usize,
                file: e["f"].as_array().and_then(|a| Some((a.first()?.as_u64()?, a.get(1)?.as_u64()?))),
            })
        })
        .collect()
}

fn save_cache(sig: &str, es: &[Entry]) {
    let Some(f) = cache_file() else { return };
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let entries: Vec<Value> = es
        .iter()
        .map(|e| json!({"t": e.tag, "n": e.name, "p": e.path, "c": e.color, "f": e.file.map(|(s, m)| json!([s, m]))}))
        .collect();
    let _ = std::fs::write(f, json!({"sig": sig, "entries": entries}).to_string());
}

fn log_file() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("plan-search").join("app.log"))
}

fn log(msg: &str) {
    use std::io::Write;
    let Some(f) = log_file() else { return };
    if std::fs::metadata(&f).map_or(false, |m| m.len() > 256 * 1024) {
        let _ = std::fs::rename(&f, f.with_file_name("app.old.log"));
    }
    if let Ok(mut h) = std::fs::OpenOptions::new().create(true).append(true).open(&f) {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let (d, r) = ((secs / 86400) as i64 + 719468, secs % 86400);
        let era = d.div_euclid(146097);
        let doe = d.rem_euclid(146097);
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let mon = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = yoe + era * 400 + i64::from(mon <= 2);
        let _ = writeln!(h, "[{year:04}-{mon:02}-{day:02} {:02}:{:02}:{:02} UTC] {msg}", r / 3600, r % 3600 / 60, r % 60);
    }
}

fn ext_of(p: &str) -> String {
    Path::new(p).extension().map_or(String::new(), |e| e.to_string_lossy().to_lowercase())
}

fn paths_of(sh: &Shared, m: &Value) -> Vec<String> {
    let all: Vec<String> = match m["paths"].as_array() {
        Some(a) => a.iter().filter_map(|v| v.as_str().map(String::from)).collect(),
        None => m["path"].as_str().map(|p| vec![p.to_string()]).unwrap_or_default(),
    };
    all.into_iter().filter(|p| allowed(sh, p)).collect()
}

fn pos_file() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("plan-search").join("window.json"))
}

fn load_pos() -> Option<(i32, i32)> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(pos_file()?).ok()?).ok()?;
    Some((v["x"].as_i64()? as i32, v["y"].as_i64()? as i32))
}

fn save_pos(x: i32, y: i32) {
    if let Some(f) = pos_file() {
        let _ = std::fs::write(f, json!({"x": x, "y": y}).to_string());
    }
}

fn start_scan(sh: &Arc<Shared>, proxy: &EventLoopProxy<UserEvent>) {
    *sh.entries.lock().unwrap() = None;
    js(proxy, json!({"t": "loading"}));
    let (sh, proxy) = (sh.clone(), proxy.clone());
    std::thread::spawn(move || {
        let roots = sh.roots.lock().unwrap().clone();
        let sig = roots_sig(&roots);
        let mut had_cache = false;
        if let Some(es) = load_cache(&sig) {
            let n = es.len();
            *sh.entries.lock().unwrap() = Some(es);
            had_cache = n > 0;
            js(&proxy, json!({"t": "ready", "n": n, "cached": true}));
        }
        let t0 = Instant::now();
        let es = scan(&roots);
        log(&format!("scan: {} folders in {} ms (cache {})", es.len(), t0.elapsed().as_millis(), had_cache));
        if es.is_empty() && had_cache {
            let n = sh.entries.lock().unwrap().as_ref().map_or(0, |e| e.len());
            js(&proxy, json!({"t": "ready", "n": n, "stale": true}));
            return;
        }
        save_cache(&sig, &es);
        let n = es.len();
        *sh.entries.lock().unwrap() = Some(es);
        js(&proxy, json!({"t": "ready", "n": n}));
    });
}

fn allowed(sh: &Shared, path: &str) -> bool {
    let Ok(p) = std::fs::canonicalize(path) else { return false };
    sh.roots
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.enabled)
        .any(|r| std::fs::canonicalize(&r.path).map_or(false, |r| p.starts_with(r)))
}

fn shell_open(path: &str) {
    unsafe {
        ShellExecuteW(null_mut(), w("open").as_ptr(), w(path).as_ptr(), null(), null(), SW_SHOWNORMAL as i32);
    }
}

fn create_shortcut() -> bool {
    use std::os::windows::process::CommandExt;
    let Ok(exe) = std::env::current_exe() else { return false };
    let script = "$d=[Environment]::GetFolderPath('Desktop');\
        $s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'File Search.lnk'));\
        $s.TargetPath=$env:FS_EXE;$s.WorkingDirectory=Split-Path $env:FS_EXE;$s.IconLocation=$env:FS_EXE+',0';$s.Save()";
    std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("FS_EXE", exe)
        .creation_flags(0x0800_0000)
        .status()
        .map_or(false, |s| s.success())
}

fn reply(proxy: &EventLoopProxy<UserEvent>, dlg: bool, v: Value) {
    let s = format!("window.recv({})", v);
    let _ = proxy.send_event(if dlg { UserEvent::DlgJs(s) } else { UserEvent::Js(s) });
}

fn curl(args: &[&str]) -> Option<Vec<u8>> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("curl.exe").args(args).creation_flags(0x0800_0000).output().ok()?;
    out.status.success().then_some(out.stdout)
}

fn newer(a: &str, b: &str) -> bool {
    let parse = |s: &str| s.trim_start_matches('v').split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parse(a) > parse(b)
}

fn check_update(sh: Arc<Shared>, proxy: EventLoopProxy<UserEvent>) {
    let api = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let Some(body) = curl(&["-sL", "--fail", "--max-time", "15", "-H", "Accept: application/vnd.github+json", &api]) else { return };
    let Ok(v) = serde_json::from_slice::<Value>(&body) else { return };
    let tag = v["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
    if tag.is_empty() || !newer(&tag, env!("CARGO_PKG_VERSION")) {
        return;
    }
    let prefix = format!("https://github.com/{REPO}/releases/download/");
    let Some(asset) = v["assets"].as_array().and_then(|a| {
        a.iter().find(|x| {
            x["name"].as_str().map_or(false, |n| n.starts_with("file-search-setup-") && n.ends_with(".exe"))
                && x["browser_download_url"].as_str().map_or(false, |u| u.starts_with(&prefix))
        })
    }) else { return };
    let url = asset["browser_download_url"].as_str().unwrap_or("").to_string();
    let digest = asset["digest"].as_str().unwrap_or("").trim_start_matches("sha256:").to_string();
    *sh.update.lock().unwrap() = Some(Update { version: tag.clone(), url, digest });
    js(&proxy, json!({"t": "update", "version": tag}));
}

fn run_update(sh: Arc<Shared>, proxy: EventLoopProxy<UserEvent>) {
    use std::os::windows::process::CommandExt;
    let fail = |proxy: &EventLoopProxy<UserEvent>| js(proxy, json!({"t": "updateFail"}));
    let Some((version, url, digest)) = sh.update.lock().unwrap().as_ref().map(|u| (u.version.clone(), u.url.clone(), u.digest.clone())) else { return };
    let dir = std::env::temp_dir().join("file-search-update");
    let dest = dir.join(format!("file-search-setup-{version}.exe"));
    let ok = std::fs::create_dir_all(&dir).is_ok()
        && curl(&["-sL", "--fail", "--max-time", "300", "-o", &dest.to_string_lossy(), &url]).is_some();
    if !ok {
        log(&format!("update {version}: download failed"));
        return fail(&proxy);
    }
    if !digest.is_empty() {
        let got = std::process::Command::new("certutil.exe")
            .args(["-hashfile"])
            .arg(&dest)
            .arg("SHA256")
            .creation_flags(0x0800_0000)
            .output()
            .ok()
            .and_then(|o| String::from_utf8_lossy(&o.stdout).lines().nth(1).map(|l| l.replace(' ', "").to_ascii_lowercase()));
        if got.as_deref() != Some(digest.to_ascii_lowercase().as_str()) {
            let _ = std::fs::remove_file(&dest);
            log(&format!("update {version}: SHA-256 mismatch"));
            return fail(&proxy);
        }
    }
    if std::process::Command::new(&dest).args(["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/RELAUNCH=1"]).spawn().is_ok() {
        let _ = proxy.send_event(UserEvent::Quit);
    } else {
        log(&format!("update {version}: installer did not start"));
        fail(&proxy);
    }
}

fn js(proxy: &EventLoopProxy<UserEvent>, v: Value) {
    let _ = proxy.send_event(UserEvent::Js(format!("window.recv({})", v)));
}

fn find_files(sh: Arc<Shared>, proxy: EventLoopProxy<UserEvent>, seq: u64, dir: String, q: String) {
    let toks = tokens(&q);
    let root = PathBuf::from(&dir);
    if toks.is_empty() {
        let hit = sh.browse.lock().unwrap().get(&dir).filter(|(t, _, _)| t.elapsed() < BROWSE_TTL).map(|(_, v, c)| (v.clone(), *c));
        if let Some((items, capped)) = hit {
            if sh.find_seq.load(Ordering::Relaxed) == seq {
                js(&proxy, json!({"t": "files", "seq": seq, "items": items}));
                js(&proxy, json!({"t": "filesDone", "seq": seq, "capped": capped}));
            }
            return;
        }
    }
    let mut all: Vec<Value> = Vec::new();
    let mut stack = vec![root.clone()];
    let mut batch: Vec<Value> = Vec::new();
    let mut total = 0usize;
    let mut last = Instant::now();
    let mut capped = false;
    'walk: while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            if sh.find_seq.load(Ordering::Relaxed) != seq {
                return;
            }
            let p = e.path();
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                stack.push(p);
            } else if ft.is_file() {
                let name = e.file_name().to_string_lossy().into_owned();
                let norm = normalize(&name);
                if toks.iter().all(|t| norm.contains(t.as_str())) {
                    let md = e.metadata().ok();
                    let size = md.as_ref().map_or(0, |m| m.len());
                    let mtime = md
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map_or(0, |d| d.as_secs());
                    let r = p.strip_prefix(&root).unwrap_or(&p).to_string_lossy().into_owned();
                    let item = json!({"p": p.to_string_lossy(), "r": r, "s": size, "m": mtime});
                    if toks.is_empty() {
                        all.push(item.clone());
                    }
                    batch.push(item);
                    total += 1;
                    if total >= MAX_FILES {
                        capped = true;
                        break 'walk;
                    }
                }
            }
            if !batch.is_empty() && last.elapsed() > Duration::from_millis(250) {
                js(&proxy, json!({"t": "files", "seq": seq, "items": std::mem::take(&mut batch)}));
                last = Instant::now();
            }
        }
    }
    if !batch.is_empty() {
        js(&proxy, json!({"t": "files", "seq": seq, "items": batch}));
    }
    if toks.is_empty() && sh.find_seq.load(Ordering::Relaxed) == seq {
        let mut cache = sh.browse.lock().unwrap();
        if cache.len() >= 20 {
            if let Some(old) = cache.iter().min_by_key(|(_, v)| v.0).map(|(k, _)| k.clone()) {
                cache.remove(&old);
            }
        }
        cache.insert(dir, (Instant::now(), all, capped));
    }
    js(&proxy, json!({"t": "filesDone", "seq": seq, "capped": capped}));
}

fn handle_ipc(sh: &Arc<Shared>, proxy: &EventLoopProxy<UserEvent>, dlg: bool, body: &str) {
    let Ok(m) = serde_json::from_str::<Value>(body) else { return };
    let s = |k: &str| m[k].as_str().unwrap_or("").to_string();
    match m["cmd"].as_str().unwrap_or("") {
        "search" => {
            let toks = tokens(&s("q"));
            let guard = sh.entries.lock().unwrap();
            let mut hits: Vec<&Entry> = match &*guard {
                Some(es) => es.iter().filter(|e| toks.iter().all(|t| e.norm.contains(t.as_str()))).collect(),
                None => Vec::new(),
            };
            let top: Vec<&str> = m["top"].as_array().map(|a| a.iter().filter_map(|v| v.as_str()).collect()).unwrap_or_default();
            if !top.is_empty() {
                hits.sort_by_key(|e| top.iter().position(|p| *p == e.path).unwrap_or(usize::MAX));
            }
            let total = hits.len();
            let items: Vec<Value> = hits
                .into_iter()
                .take(MAX_FOLDERS)
                .map(|e| json!({"tag": e.tag, "name": e.name, "path": e.path, "c": e.color, "file": e.file.map(|(s, m)| json!([s, m]))}))
                .collect();
            js(proxy, json!({"t": "folders", "items": items, "total": total}));
        }
        "open" => {
            let p = s("path");
            if allowed(&sh, &p) {
                shell_open(&p);
            }
        }
        "openfile" => {
            let p = s("path");
            if allowed(&sh, &p) {
                shell_open(&p);
            }
        }
        "find" => {
            let (dir, q) = (s("dir"), s("q"));
            let seq = m["seq"].as_u64().unwrap_or(0);
            sh.find_seq.store(seq, Ordering::Relaxed);
            if allowed(&sh, &dir) {
                let (sh, proxy) = (sh.clone(), proxy.clone());
                std::thread::spawn(move || find_files(sh, proxy, seq, dir, q));
            }
        }
        "hello" => {
            reply(proxy, dlg, json!({"t": "init", "lang": sh.lang.lock().unwrap().clone()}));
            if !dlg {
                if !sh.checked.swap(true, Ordering::Relaxed) {
                    let (sh, proxy) = (sh.clone(), proxy.clone());
                    std::thread::spawn(move || check_update(sh, proxy));
                }
                if let Some(es) = &*sh.entries.lock().unwrap() {
                    js(proxy, json!({"t": "ready", "n": es.len()}));
                }
            }
        }
        "cancel" => sh.find_seq.store(u64::MAX, Ordering::Relaxed),
        "rescan" => {
            sh.browse.lock().unwrap().clear();
            start_scan(sh, proxy);
        }
        "getSettings" => {
            let roots = sh.roots.lock().unwrap().clone();
            reply(proxy, dlg, json!({"t": "settings", "roots": roots_to_json(&roots), "version": env!("CARGO_PKG_VERSION")}));
        }
        "defaults" => {
            reply(proxy, dlg, json!({"t": "settings", "roots": roots_to_json(&default_roots()), "version": env!("CARGO_PKG_VERSION")}));
        }
        "saveSettings" => {
            let roots = roots_from_json(&m["roots"]);
            let lang = s("lang");
            save_settings(&roots, &lang);
            *sh.lang.lock().unwrap() = lang.clone();
            *sh.roots.lock().unwrap() = roots;
            js(proxy, json!({"t": "applied", "lang": lang}));
            start_scan(sh, proxy);
            let _ = proxy.send_event(UserEvent::CloseDlg);
        }
        "shortcut" => {
            let proxy = proxy.clone();
            std::thread::spawn(move || {
                let ok = create_shortcut();
                reply(&proxy, dlg, json!({"t": "shortcut", "ok": ok}));
            });
        }
        "gsurl" => shell_open(GS_URL),
        "update" => {
            let (sh, proxy) = (sh.clone(), proxy.clone());
            std::thread::spawn(move || run_update(sh, proxy));
        }
        "openlog" => {
            if let Some(f) = log_file().filter(|f| f.is_file()) {
                use std::os::windows::process::CommandExt;
                let _ = std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", f.display())).spawn();
            } else {
                reply(proxy, dlg, json!({"t": "nolog"}));
            }
        }
        "reveal" => {
            let p = s("path");
            if allowed(sh, &p) {
                use std::os::windows::process::CommandExt;
                let _ = std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", p)).spawn();
            }
        }
        "clip" => {
            let ps = paths_of(sh, &m);
            if !ps.is_empty() {
                std::thread::spawn(move || {
                    use std::os::windows::process::CommandExt;
                    let _ = std::process::Command::new("powershell.exe")
                        .args(["-NoProfile", "-NonInteractive", "-Command", "Set-Clipboard -LiteralPath ($env:FS_PATH -split '\\|')"])
                        .env("FS_PATH", ps.join("|"))
                        .creation_flags(0x0800_0000)
                        .status();
                });
            }
        }
        "cliptext" => {
            let text = s("text");
            std::thread::spawn(move || {
                use std::os::windows::process::CommandExt;
                let _ = std::process::Command::new("powershell.exe")
                    .args(["-NoProfile", "-NonInteractive", "-Command", "Set-Clipboard -Value $env:FS_TEXT"])
                    .env("FS_TEXT", text)
                    .creation_flags(0x0800_0000)
                    .status();
            });
        }
        "drag" => {
            let ps = paths_of(sh, &m);
            if !ps.is_empty() {
                let _ = proxy.send_event(UserEvent::Drag(ps));
            }
        }
        "wide" => {
            let _ = proxy.send_event(UserEvent::Wide(m["wide"].as_bool().unwrap_or(true)));
        }
        "title" => {
            let _ = proxy.send_event(if dlg { UserEvent::DlgTitle(s("title")) } else { UserEvent::Title(s("title")) });
        }
        "openDlg" => {
            let _ = proxy.send_event(UserEvent::OpenDlg(s("kind")));
        }
        "closeDlg" => {
            let _ = proxy.send_event(UserEvent::CloseDlg);
        }
        "browse" => {
            let idx = m["idx"].as_u64().unwrap_or(0);
            let proxy = proxy.clone();
            std::thread::spawn(move || {
                if let Some(dir) = rfd::FileDialog::new().pick_folder() {
                    let name = dir.file_name().map_or(String::new(), |n| n.to_string_lossy().into_owned());
                    reply(&proxy, dlg, json!({"t": "picked", "idx": idx, "path": dir.to_string_lossy(), "name": name}));
                }
            });
        }
        _ => {}
    }
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "pdf" | "ai" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "txt" | "csv" | "log" => "application/octet-stream",
        _ => "application/octet-stream",
    }
}

fn find_gs() -> Option<PathBuf> {
    let names = ["gswin64c.exe", "gswin32c.exe"];
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            for n in names {
                let p = dir.join(n);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    for base in [r"C:\Program Files\gs", r"C:\Program Files (x86)\gs"] {
        let mut vers: Vec<PathBuf> = subdirs(Path::new(base));
        vers.sort();
        for v in vers.into_iter().rev() {
            for n in names {
                let p = v.join("bin").join(n);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

fn query_num(uri: &wry::http::Uri, key: &str) -> u32 {
    let pre = format!("{key}=");
    uri.query().and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix(pre.as_str()))).and_then(|v| v.parse().ok()).unwrap_or(0)
}

fn convert_tiff(path: &str, page: u32) -> Option<(Vec<u8>, u32)> {
    use std::hash::{Hash, Hasher};
    use std::os::windows::process::CommandExt;
    let md = std::fs::metadata(path).ok()?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (path, md.len(), md.modified().ok()).hash(&mut h);
    let dir = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("plan-search").join("cache");
    std::fs::create_dir_all(&dir).ok()?;
    let out = dir.join(format!("{:016x}_{page}.png", h.finish()));
    let cnt = dir.join(format!("{:016x}_{page}.png.n", h.finish()));
    let read = |out: &Path, cnt: &Path| -> Option<(Vec<u8>, u32)> {
        let b = std::fs::read(out).ok().filter(|b| !b.is_empty())?;
        let n = std::fs::read_to_string(cnt).ok()?.trim().parse().ok()?;
        Some((b, n))
    };
    if let Some(r) = read(&out, &cnt) {
        return Some(r);
    }
    let _g = CONVERT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Drawing;\
        $i=[System.Drawing.Image]::FromFile($env:FS_IN);try{\
        $d=[System.Drawing.Imaging.FrameDimension]::Page;$c=$i.GetFrameCount($d);\
        [System.IO.File]::WriteAllText($env:FS_OUT+'.n',[string]$c);\
        $i.SelectActiveFrame($d,[Math]::Min([int]$env:FS_PAGE,$c-1))|Out-Null;\
        $i.Save($env:FS_OUT,[System.Drawing.Imaging.ImageFormat]::Png)}finally{$i.Dispose()}";
    let mut child = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("FS_IN", path)
        .env("FS_OUT", &out)
        .env("FS_PAGE", page.to_string())
        .creation_flags(0x0800_0000)
        .spawn()
        .ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait().ok()? {
            Some(st) if st.success() => break,
            Some(_) => return None,
            None if start.elapsed() > Duration::from_secs(60) => {
                let _ = child.kill();
                return None;
            }
            None => std::thread::sleep(Duration::from_millis(100)),
        }
    }
    read(&out, &cnt)
}

fn render_eps(path: &str) -> Option<Vec<u8>> {
    use std::os::windows::process::CommandExt;
    let gs = find_gs()?;
    let out = std::process::Command::new(gs)
        .args(["-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dEPSCrop", "-sDEVICE=png16m", "-r110", "-dTextAlphaBits=4", "-dGraphicsAlphaBits=4", "-sOutputFile=-"])
        .arg(path)
        .creation_flags(0x0800_0000)
        .output()
        .ok()?;
    (out.status.success() && !out.stdout.is_empty()).then_some(out.stdout)
}

static CONVERT_LOCK: Mutex<()> = Mutex::new(());

fn convert_office(path: &str) -> Option<Vec<u8>> {
    convert_with_office(path).or_else(|| convert_with_libreoffice(path))
}

fn find_soffice() -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    for base in [r"C:\Program Files\LibreOffice\program", r"C:\Program Files (x86)\LibreOffice\program"] {
        dirs.push(PathBuf::from(base));
    }
    dirs.into_iter().map(|d| d.join("soffice.exe")).find(|p| p.is_file())
}

fn convert_with_libreoffice(path: &str) -> Option<Vec<u8>> {
    use std::hash::{Hash, Hasher};
    use std::os::windows::process::CommandExt;
    let ext = Path::new(path).extension()?.to_string_lossy().to_ascii_lowercase();
    if !matches!(ext.as_str(), "doc" | "docx" | "rtf" | "ppt" | "pptx" | "pps" | "ppsx" | "xls" | "xlsx" | "xlsm") {
        return None;
    }
    let soffice = find_soffice()?;
    let md = std::fs::metadata(path).ok()?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (path, md.len(), md.modified().ok()).hash(&mut h);
    let dir = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("plan-search").join("cache");
    std::fs::create_dir_all(&dir).ok()?;
    let out = dir.join(format!("{:016x}.pdf", h.finish()));
    if let Some(b) = std::fs::read(&out).ok().filter(|b| !b.is_empty()) {
        return Some(b);
    }
    let _g = CONVERT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let tmp = out.with_extension("tmp");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).ok()?;
    let mut child = std::process::Command::new(soffice)
        .args(["--headless", "--convert-to", "pdf", "--outdir"])
        .arg(&tmp)
        .arg(path)
        .creation_flags(0x0800_0000)
        .spawn()
        .ok()?;
    let start = Instant::now();
    let ok = loop {
        match child.try_wait().ok()? {
            Some(st) => break st.success(),
            None if start.elapsed() > Duration::from_secs(90) => {
                let _ = child.kill();
                break false;
            }
            None => std::thread::sleep(Duration::from_millis(150)),
        }
    };
    let pdf = if ok {
        std::fs::read_dir(&tmp).ok()?.flatten().map(|e| e.path()).find(|p| p.extension().map_or(false, |x| x == "pdf"))
    } else {
        None
    };
    let bytes = pdf.and_then(|p| std::fs::read(p).ok()).filter(|b| !b.is_empty());
    let _ = std::fs::remove_dir_all(&tmp);
    if let Some(b) = &bytes {
        let _ = std::fs::write(&out, b);
    }
    bytes
}

fn convert_with_office(path: &str) -> Option<Vec<u8>> {
    use std::hash::{Hash, Hasher};
    use std::os::windows::process::CommandExt;
    let ext = Path::new(path).extension()?.to_string_lossy().to_ascii_lowercase();
    let kind = match ext.as_str() {
        "doc" | "docx" | "rtf" => "word",
        "ppt" | "pptx" | "pps" | "ppsx" => "ppt",
        "xls" | "xlsx" | "xlsm" => "excel",
        _ => return None,
    };
    let md = std::fs::metadata(path).ok()?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (path, md.len(), md.modified().ok()).hash(&mut h);
    let dir = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("plan-search").join("cache");
    std::fs::create_dir_all(&dir).ok()?;
    let out = dir.join(format!("{:016x}.pdf", h.finish()));
    if let Ok(b) = std::fs::read(&out) {
        if !b.is_empty() {
            return Some(b);
        }
    }
    let _g = CONVERT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let script = r#"$ErrorActionPreference='Stop'
if($env:FS_KIND -eq 'word'){
 $a=New-Object -ComObject Word.Application; $a.Visible=$false; $a.DisplayAlerts=0
 try{ $d=$a.Documents.Open($env:FS_IN,$false,$true,$false); $d.ExportAsFixedFormat($env:FS_OUT,17); $d.Close($false) } finally { if($a.Documents.Count -eq 0){$a.Quit()} }
} elseif($env:FS_KIND -eq 'excel'){
 $a=New-Object -ComObject Excel.Application; $a.Visible=$false; $a.DisplayAlerts=$false
 try{ $b=$a.Workbooks.Open($env:FS_IN,0,$true); $b.ExportAsFixedFormat(0,$env:FS_OUT); $b.Close($false) } finally { if($a.Workbooks.Count -eq 0){$a.Quit()} }
} else {
 $a=New-Object -ComObject PowerPoint.Application
 try{ $p=$a.Presentations.Open($env:FS_IN,-1,0,0); $p.SaveAs($env:FS_OUT,32); $p.Close() } finally { if($a.Presentations.Count -eq 0){$a.Quit()} }
}"#;
    let mut child = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("FS_KIND", kind)
        .env("FS_IN", path)
        .env("FS_OUT", &out)
        .creation_flags(0x0800_0000)
        .spawn()
        .ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait().ok()? {
            Some(st) if st.success() => break,
            Some(_) => return None,
            None if start.elapsed() > Duration::from_secs(90) => {
                let _ = child.kill();
                return None;
            }
            None => std::thread::sleep(Duration::from_millis(150)),
        }
    }
    std::fs::read(&out).ok().filter(|b| !b.is_empty())
}

fn file_param(uri: &wry::http::Uri) -> String {
    uri.query()
        .and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("p=")))
        .map(|v| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned())
        .unwrap_or_default()
}

fn respond(sh: &Shared, req: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let uri = req.uri();
    let build = |status: u16, ct: &str, body: Vec<u8>| {
        Response::builder()
            .status(status)
            .header("Content-Type", ct)
            .body(Cow::Owned(body))
            .unwrap()
    };
    match uri.path() {
        "/" => build(200, "text/html; charset=utf-8", INDEX_HTML.as_bytes().to_vec()),
        "/app.js" => build(200, "text/javascript; charset=utf-8", APP_JS.as_bytes().to_vec()),
        "/dlg.js" => build(200, "text/javascript; charset=utf-8", DLG_JS.as_bytes().to_vec()),
        "/dlg-settings" => build(200, "text/html; charset=utf-8", SETTINGS_HTML.as_bytes().to_vec()),
        "/dlg-manual" => build(200, "text/html; charset=utf-8", MANUAL_HTML.as_bytes().to_vec()),
        "/file" => {
            let p = file_param(uri);
            if !allowed(&sh, &p) {
                return build(403, "text/plain", Vec::new());
            }
            match std::fs::read(&p) {
                Ok(bytes) if p.to_ascii_lowercase().ends_with(".ai") && !bytes.starts_with(b"%PDF") => build(415, "text/plain", Vec::new()),
                Ok(bytes) => build(200, mime(&p), bytes),
                Err(_) => build(404, "text/plain", Vec::new()),
            }
        }
        _ => build(404, "text/plain", Vec::new()),
    }
}

fn build_view(ctx: &mut WebContext, window: &tao::window::Window, sh: &Arc<Shared>, proxy: &EventLoopProxy<UserEvent>, url: &str, dlg: bool) -> wry::WebView {
    let (sh_p, sh_i, proxy_i) = (sh.clone(), sh.clone(), proxy.clone());
    WebViewBuilder::new_with_web_context(ctx)
        .with_asynchronous_custom_protocol("app".into(), move |_id, req, responder| {
            if req.uri().path() == "/convert" {
                let p = file_param(req.uri());
                let ok = allowed(&sh_p, &p);
                std::thread::spawn(move || {
                    let (status, body) = match ok.then(|| convert_office(&p)).flatten() {
                        Some(pdf) => (200, pdf),
                        None if ok => { log(&format!("convert failed: .{}", ext_of(&p))); (501, Vec::new()) }
                        None => (403, Vec::new()),
                    };
                    responder.respond(Response::builder().status(status).header("Content-Type", "application/pdf").body(Cow::Owned(body)).unwrap());
                });
            } else if req.uri().path() == "/tiff" {
                let p = file_param(req.uri());
                let page = query_num(req.uri(), "n");
                let ok = allowed(&sh_p, &p);
                std::thread::spawn(move || {
                    let (status, body, pages) = match ok.then(|| convert_tiff(&p, page)).flatten() {
                        Some((png, n)) => (200, png, n),
                        None if ok => { log("tiff convert failed"); (501, Vec::new(), 0) }
                        None => (403, Vec::new(), 0),
                    };
                    responder.respond(Response::builder().status(status).header("Content-Type", "image/png").header("X-Pages", pages.to_string()).body(Cow::Owned(body)).unwrap());
                });
            } else if req.uri().path() == "/render" {
                let p = file_param(req.uri());
                let ok = allowed(&sh_p, &p);
                std::thread::spawn(move || {
                    let (status, body) = match ok.then(|| render_eps(&p)).flatten() {
                        Some(png) => (200, png),
                        None if ok => (501, Vec::new()),
                        None => (403, Vec::new()),
                    };
                    responder.respond(Response::builder().status(status).header("Content-Type", "image/png").body(Cow::Owned(body)).unwrap());
                });
            } else {
                responder.respond(respond(&sh_p, req));
            }
        })
        .with_ipc_handler(move |req| handle_ipc(&sh_i, &proxy_i, dlg, req.body()))
        .with_url(url)
        .build(window)
        .unwrap()
}

fn single_instance(proxy: EventLoopProxy<UserEvent>) -> bool {
    let key = std::env::var("LOCALAPPDATA").unwrap_or_default().bytes().fold(5381u32, |h, b| h.wrapping_mul(33) ^ b as u32);
    let mname = w(&format!("Local\\FileSearch-{key:08x}"));
    let ename = w(&format!("Local\\FileSearch-evt-{key:08x}"));
    unsafe {
        CreateMutexW(null(), 0, mname.as_ptr());
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let e = OpenEventW(EVENT_MODIFY_STATE, 0, ename.as_ptr());
            if !e.is_null() {
                SetEvent(e);
            }
            return false;
        }
        let e = CreateEventW(null(), 0, 0, ename.as_ptr()) as usize;
        std::thread::spawn(move || loop {
            WaitForSingleObject(e as _, INFINITE);
            let _ = proxy.send_event(UserEvent::Focus);
        });
    }
    true
}

fn main() {
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    if !single_instance(proxy.clone()) {
        return;
    }
    std::panic::set_hook(Box::new(|i| log(&format!("panic: {i}"))));
    log(&format!("start v{}", env!("CARGO_PKG_VERSION")));

    let (mon_w, mon_h, scale) = event_loop.primary_monitor().map_or((1600.0, 900.0, 1.0), |m| {
        (m.size().width as f64 / m.scale_factor(), m.size().height as f64 / m.scale_factor(), m.scale_factor())
    });
    let height = (mon_h - 120.0 / scale.max(1.0)).max(600.0);
    let width = (mon_w - 20.0).clamp(900.0, 1500.0);
    let window = WindowBuilder::new()
        .with_title("検索画面 - okadev")
        .with_window_icon(Icon::from_resource(1, None).ok())
        .with_inner_size(LogicalSize::new(COMPACT_WIDTH, height))
        .with_position(LogicalPosition::new(0.0, 0.0))
        .build(&event_loop)
        .unwrap();
    if let Some((x, y)) = load_pos() {
        let visible = window.available_monitors().any(|m| {
            let (p, sz) = (m.position(), m.size());
            x + 60 >= p.x && x + 60 < p.x + sz.width as i32 && y >= p.y && y + 60 < p.y + sz.height as i32
        });
        if visible {
            window.set_outer_position(PhysicalPosition::new(x, y));
        }
    }

    let (roots, lang) = load_settings();
    let sh = Arc::new(Shared { entries: Mutex::new(None), find_seq: AtomicU64::new(0), roots: Mutex::new(roots), lang: Mutex::new(lang), update: Mutex::new(None), checked: AtomicBool::new(false), browse: Mutex::new(Default::default()) });
    start_scan(&sh, &proxy);

    let data_dir = std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("plan-search"));
    let mut ctx = WebContext::new(data_dir);
    let webview = build_view(&mut ctx, &window, &sh, &proxy, "http://app.localhost/", false);
    let mut dlg: Option<(tao::window::Window, wry::WebView)> = None;

    event_loop.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UserEvent::Js(s)) => {
                let _ = webview.evaluate_script(&s);
            }
            Event::UserEvent(UserEvent::DlgJs(s)) => {
                if let Some((_, wv)) = &dlg {
                    let _ = wv.evaluate_script(&s);
                }
            }
            Event::UserEvent(UserEvent::Title(s)) => window.set_title(&s),
            Event::UserEvent(UserEvent::DlgTitle(s)) => {
                if let Some((w, _)) = &dlg {
                    w.set_title(&s);
                }
            }
            Event::UserEvent(UserEvent::OpenDlg(kind)) => {
                if let Some((w, _)) = &dlg {
                    w.set_focus();
                } else {
                    let (dw, dh, url, title) = if kind == "manual" {
                        (800.0, 700.0, "http://app.localhost/dlg-manual", "マニュアル")
                    } else {
                        (940.0, 720.0, "http://app.localhost/dlg-settings", "設定")
                    };
                    let sf = window.scale_factor();
                    let pos = window.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
                    let size = window.outer_size();
                    let (pw, ph) = ((dw * sf) as i32, (dh * sf) as i32);
                    let (x, y) = if (size.width as f64) / sf < COMPACT_WIDTH * 1.5 {
                        (pos.x + size.width as i32, pos.y)
                    } else if let Some(m) = window.current_monitor() {
                        let (mp, ms) = (m.position(), m.size());
                        (mp.x + (ms.width as i32 - pw) / 2, mp.y + (ms.height as i32 - ph) / 2)
                    } else {
                        (pos.x + (size.width as i32 - pw) / 2, pos.y + (size.height as i32 - ph) / 2)
                    };
                    let (x, y) = (x.max(0), y.max(0));
                    if let Ok(w) = WindowBuilder::new()
                        .with_title(title)
                        .with_window_icon(Icon::from_resource(1, None).ok())
                        .with_owner_window(window.hwnd())
                        .with_minimizable(false)
                        .with_inner_size(LogicalSize::new(dw, dh))
                        .with_position(PhysicalPosition::new(x, y))
                        .build(target)
                    {
                        let view = build_view(&mut ctx, &w, &sh, &proxy, url, true);
                        unsafe { EnableWindow(window.hwnd() as _, 0) };
                        dlg = Some((w, view));
                    }
                }
            }
            Event::UserEvent(UserEvent::Quit) => *flow = ControlFlow::Exit,
            Event::UserEvent(UserEvent::Focus) => {
                let w = dlg.as_ref().map_or(&window, |(w, _)| w);
                w.set_minimized(false);
                w.set_focus();
            }
            Event::UserEvent(UserEvent::CloseDlg) => {
                if dlg.is_some() {
                    unsafe { EnableWindow(window.hwnd() as _, 1) };
                    dlg = None;
                    window.set_focus();
                }
            }
            Event::UserEvent(UserEvent::Drag(p)) => {
                let _ = drag::start_drag(
                    &window,
                    drag::DragItem::Files(p.into_iter().map(PathBuf::from).collect()),
                    drag::Image::Raw(DRAG_ICON.to_vec()),
                    |_, _| {},
                    Default::default(),
                );
            }
            Event::UserEvent(UserEvent::Wide(wide)) => {
                window.set_inner_size(LogicalSize::new(if wide { width } else { COMPACT_WIDTH }, height));
            }
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } => {
                if dlg.as_ref().map_or(false, |(w, _)| w.id() == window_id) {
                    unsafe { EnableWindow(window.hwnd() as _, 1) };
                    dlg = None;
                    window.set_focus();
                } else {
                    if let Ok(p) = window.outer_position() {
                        save_pos(p.x, p.y);
                    }
                    *flow = ControlFlow::Exit;
                }
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_ignores_width_case_and_kabu() {
        assert_eq!(normalize("ＡＢＣ"), normalize("abc"));
        assert_eq!(normalize("㈱テスト"), normalize("テスト"));
        assert_eq!(tokens("  Ａ1   b2 ").len(), 2);
    }

    #[test]
    fn newer_compares_numerically() {
        assert!(newer("0.4.1", "0.4.0"));
        assert!(newer("v0.10.0", "0.9.9"));
        assert!(!newer("0.4.0", "0.4.0"));
        assert!(!newer("0.3.9", "0.4.0"));
    }

    #[test]
    fn query_params_are_decoded() {
        let u: wry::http::Uri = "http://app.localhost/tiff?p=C%3A%5Ca%20b.tif&n=2".parse().unwrap();
        assert_eq!(file_param(&u), r"C:\a b.tif");
        assert_eq!(query_num(&u, "n"), 2);
        assert_eq!(query_num(&u, "missing"), 0);
    }

    #[test]
    fn ext_is_lowercase_without_dot() {
        assert_eq!(ext_of(r"C:\x\Plan.XLSX"), "xlsx");
        assert_eq!(ext_of(r"C:\x\noext"), "");
    }
}
