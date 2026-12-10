//! Monitor in rete: LiveTools Monitor (the `monitor/` app, on a computer plugged into a
//! screen) shows the Gobbo or the Video of this computer over the local network, in place
//! of NDI. The monitor gives itself a name and announces it; here the user picks, for each
//! monitor found, what it shows (Impostazioni › Monitor in rete).
//!
//! - Every monitor broadcasts a UDP beacon each second on port 47325 { app:
//!   "livetools-monitor", v, id, name, port, controller, mode }; this computer listens
//!   (monitor_scan) and connects over TCP to the ones it uses (monitor_assign).
//! - Lines of JSON over TCP. Computer → monitor: hello { id, name }, mode { mode, latency },
//!   state { key, value } (prompter, video, transport, media: sent whole when it connects,
//!   then only what changes), identify, pong { at, now }. Monitor → computer: welcome {
//!   id, name, v }, status { files, pedal }, cmd { cmd, args } (the pedal of the monitor),
//!   ping { at } (the monitor keeps its clock on this computer's one).
//! - The videos are not streamed as pictures (as NDI does): the monitor downloads the files
//!   from the small HTTP server here (port 47327, only the files of the setlist, with Range so
//!   a video not downloaded yet can also play from here) and plays them in time with the
//!   transport. Full quality, little network.
//!
//! Events: "monitor-net" { t: "beacons" | "links" | "cmd" }.

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const BEACON_PORT: u16 = 47325;
const MONITOR_PORT: u16 = 47326;
const MEDIA_PORT: u16 = 47327;
const STALE: Duration = Duration::from_secs(5);
pub const MODES: [&str; 2] = ["prompter", "video"];

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn instance_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| format!("{:016x}", rand::random::<u64>()))
}

/// The name of this computer, as the monitors show who drives them.
fn computer_name() -> String {
    std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| "LiveTools".into())
}

fn emit(app: &AppHandle, payload: Value) {
    let _ = app.emit("monitor-net", payload);
}

fn send_line(stream: &mut TcpStream, msg: &Value) -> bool {
    let mut line = msg.to_string();
    line.push('\n');
    stream.write_all(line.as_bytes()).is_ok()
}

// ---------- Beacons (the monitors on the network) ----------

struct Beacon {
    info: Value,
    seen: Instant,
}

struct Scan {
    on: bool,
    beacons: HashMap<String, Beacon>,
}

fn scan_slot() -> &'static Mutex<Scan> {
    static S: OnceLock<Mutex<Scan>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(Scan { on: false, beacons: HashMap::new() }))
}

fn beacons_json(s: &Scan) -> Value {
    let mut list: Vec<Value> = s.beacons.values().filter(|b| b.seen.elapsed() < STALE).map(|b| b.info.clone()).collect();
    list.sort_by(|a, b| a["name"].as_str().unwrap_or("").to_lowercase().cmp(&b["name"].as_str().unwrap_or("").to_lowercase()));
    Value::Array(list)
}

fn start_scan(app: AppHandle) -> Result<(), String> {
    let sock = UdpSocket::bind(("0.0.0.0", BEACON_PORT)).map_err(|e| format!("Monitor in rete: porta {BEACON_PORT} occupata ({e})"))?;
    let _ = sock.set_read_timeout(Some(Duration::from_secs(1)));
    thread::spawn(move || {
        let mut buf = [0u8; 2048];
        loop {
            if !scan_slot().lock().on {
                break;
            }
            let got = sock.recv_from(&mut buf);
            let mut s = scan_slot().lock();
            let before = s.beacons.len();
            s.beacons.retain(|_, b| b.seen.elapsed() < STALE);
            let mut changed = s.beacons.len() != before;
            if let Ok((n, from)) = got {
                if let Ok(mut v) = serde_json::from_slice::<Value>(&buf[..n]) {
                    if v["app"] == "livetools-monitor" && v["id"].is_string() {
                        v["addr"] = json!(SocketAddr::new(from.ip(), v["port"].as_u64().unwrap_or(MONITOR_PORT as u64) as u16).to_string());
                        // Driven by this computer or by another LiveTools.
                        v["mine"] = json!(v["controllerId"].as_str() == Some(instance_id()));
                        let id = v["id"].as_str().unwrap_or("").to_string();
                        changed |= s.beacons.get(&id).map(|b| b.info != v).unwrap_or(true);
                        s.beacons.insert(id, Beacon { info: v, seen: Instant::now() });
                    }
                }
            }
            if changed {
                emit(&app, json!({ "t": "beacons", "beacons": beacons_json(&s) }));
            }
        }
    });
    Ok(())
}

/// Listens to the monitors on the network (`on`), or stops: the ones heard now.
#[tauri::command]
pub fn monitor_scan(app: AppHandle, on: bool) -> Result<Value, String> {
    let start = {
        let mut s = scan_slot().lock();
        let start = on && !s.on;
        s.on = on;
        if !on {
            s.beacons.clear();
        }
        start
    };
    if start {
        if let Err(e) = start_scan(app) {
            scan_slot().lock().on = false;
            return Err(e);
        }
    }
    Ok(beacons_json(&scan_slot().lock()))
}

// ---------- Links (the monitors this computer drives) ----------

#[derive(Deserialize, Clone, PartialEq)]
pub struct Assign {
    id: String,
    addr: String,
    mode: String,
    #[serde(default)]
    latency: u32,
}

struct Link {
    want: Assign,
    gen: u64,
    stream: Option<TcpStream>,
    connected: bool,
    /// welcome and status of the monitor: its name, the videos it has, its pedal.
    info: Value,
    error: Option<String>,
}

struct Links {
    links: HashMap<String, Link>,
    /// What the monitors show, by part (prompter, video, transport, media): sent whole to who connects.
    state: Map<String, Value>,
    shared: String,
}

fn links_slot() -> &'static Mutex<Links> {
    static L: OnceLock<Mutex<Links>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(Links { links: HashMap::new(), state: Map::new(), shared: String::new() }))
}

static GEN: AtomicU64 = AtomicU64::new(1);

fn links_json(l: &Links) -> Value {
    Value::Array(
        l.links
            .iter()
            .map(|(id, k)| {
                json!({
                    "id": id, "addr": k.want.addr, "mode": k.want.mode, "connected": k.connected,
                    "name": k.info["name"], "files": k.info["files"], "pedal": k.info["pedal"],
                    "version": k.info["v"], "error": k.error,
                })
            })
            .collect(),
    )
}

fn share_links(app: &AppHandle, l: &mut Links) {
    let v = links_json(l);
    let s = v.to_string();
    if s != l.shared {
        l.shared = s;
        emit(app, json!({ "t": "links", "links": v }));
    }
}

fn still(id: &str, gen: u64) -> bool {
    links_slot().lock().links.get(id).is_some_and(|k| k.gen == gen)
}

fn parse_addr(addr: &str) -> Option<SocketAddr> {
    addr.parse::<SocketAddr>().ok().or_else(|| addr.parse::<IpAddr>().ok().map(|ip| SocketAddr::new(ip, MONITOR_PORT)))
}

fn mode_msg(a: &Assign) -> Value {
    json!({ "t": "mode", "mode": a.mode, "latency": a.latency })
}

fn run_link(app: AppHandle, id: String, gen: u64) {
    while still(&id, gen) {
        let want = match links_slot().lock().links.get(&id) {
            Some(k) => k.want.clone(),
            None => return,
        };
        let set_error = |e: Option<String>| {
            let mut l = links_slot().lock();
            if let Some(k) = l.links.get_mut(&id).filter(|k| k.gen == gen) {
                k.error = e;
            }
            share_links(&app, &mut l);
        };
        let Some(sock) = parse_addr(&want.addr) else {
            set_error(Some("Indirizzo non valido".into()));
            thread::sleep(Duration::from_secs(2));
            continue;
        };
        match TcpStream::connect_timeout(&sock, Duration::from_secs(2)) {
            Ok(mut stream) => {
                let _ = stream.set_nodelay(true);
                let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                let _ = stream.set_read_timeout(Some(STALE));
                // Hello, what to show, and everything there is to show now.
                let ok = {
                    let mut l = links_slot().lock();
                    let parts: Vec<Value> = l.state.iter().map(|(k, v)| json!({ "t": "state", "key": k, "value": v })).collect();
                    let mut ok = send_line(&mut stream, &json!({ "t": "hello", "id": instance_id(), "name": computer_name() }))
                        && send_line(&mut stream, &mode_msg(&want));
                    for m in &parts {
                        ok = ok && send_line(&mut stream, m);
                    }
                    if let Some(k) = l.links.get_mut(&id).filter(|k| k.gen == gen) {
                        k.stream = stream.try_clone().ok();
                        k.error = None;
                    }
                    ok
                };
                if ok {
                    for line in BufReader::new(stream).lines() {
                        if !still(&id, gen) {
                            return;
                        }
                        let Ok(line) = line else { break };
                        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
                        let mut l = links_slot().lock();
                        let Some(k) = l.links.get_mut(&id).filter(|k| k.gen == gen) else { return };
                        match msg["t"].as_str() {
                            Some("welcome") => {
                                k.connected = true;
                                k.info["name"] = msg["name"].clone();
                                k.info["v"] = msg["v"].clone();
                            }
                            Some("status") => {
                                if let Some(o) = msg.as_object() {
                                    for (key, v) in o.iter().filter(|(key, _)| key.as_str() != "t") {
                                        k.info[key] = v.clone();
                                    }
                                }
                            }
                            Some("ping") => {
                                let pong = json!({ "t": "pong", "at": msg["at"], "now": now_ms() });
                                if let Some(s) = k.stream.as_mut() {
                                    send_line(s, &pong);
                                }
                            }
                            Some("busy") => {
                                // Another LiveTools uses it: the monitor closes, this tries again until it is free.
                                k.error = Some(format!("Usato da {}", msg["by"].as_str().unwrap_or("un altro computer")));
                            }
                            Some("cmd") => {
                                let name = k.info["name"].clone();
                                emit(&app, json!({ "t": "cmd", "cmd": msg["cmd"], "args": msg["args"], "from": name, "id": id }));
                            }
                            _ => {}
                        }
                        share_links(&app, &mut l);
                    }
                }
                if !still(&id, gen) {
                    return;
                }
                let mut l = links_slot().lock();
                if let Some(k) = l.links.get_mut(&id).filter(|k| k.gen == gen) {
                    k.stream = None;
                    k.connected = false;
                }
                share_links(&app, &mut l);
            }
            Err(e) => set_error(Some(e.to_string())),
        }
        thread::sleep(Duration::from_secs(2));
    }
}

fn drop_link(k: &Link) {
    if let Some(s) = &k.stream {
        let _ = s.shutdown(std::net::Shutdown::Both);
    }
}

/// The monitors this computer drives now ([{ id, addr, mode, latency }], mode "prompter" or
/// "video"): the new ones are connected, the ones left out let go (their screen goes back
/// to waiting), a new mode or delay is sent at once.
#[tauri::command]
pub fn monitor_assign(app: AppHandle, list: Vec<Assign>) {
    let mut l = links_slot().lock();
    let wanted: HashSet<String> = list.iter().filter(|a| MODES.contains(&a.mode.as_str())).map(|a| a.id.clone()).collect();
    l.links.retain(|id, k| {
        let keep = wanted.contains(id);
        if !keep {
            // Told first, so the screen does not wait for the link to time out.
            if let Some(s) = k.stream.as_mut() {
                send_line(s, &json!({ "t": "mode", "mode": "off" }));
            }
            drop_link(k);
        }
        keep
    });
    for a in list.into_iter().filter(|a| wanted.contains(&a.id)) {
        if let Some(k) = l.links.get_mut(&a.id) {
            if k.want == a {
                continue;
            }
            let moved = k.want.addr != a.addr;
            k.want = a.clone();
            if moved {
                // The monitor is at another address now: connect again there.
                drop_link(k);
                k.gen = GEN.fetch_add(1, Ordering::Relaxed);
                k.connected = false;
                k.stream = None;
                let (app, id, gen) = (app.clone(), a.id.clone(), k.gen);
                thread::spawn(move || run_link(app, id, gen));
            } else if let Some(s) = k.stream.as_mut() {
                send_line(s, &mode_msg(&a));
            }
            continue;
        }
        let gen = GEN.fetch_add(1, Ordering::Relaxed);
        l.links.insert(a.id.clone(), Link { want: a.clone(), gen, stream: None, connected: false, info: json!({}), error: None });
        let (app, id) = (app.clone(), a.id.clone());
        thread::spawn(move || run_link(app, id, gen));
    }
    l.shared.clear();
    share_links(&app, &mut l);
}

/// One part of what the monitors show (`key`: prompter, video, transport), sent to every
/// monitor connected only when it changes.
#[tauri::command]
pub fn monitor_publish(key: String, value: Value) {
    let mut l = links_slot().lock();
    publish(&mut l, key, value);
}

fn publish(l: &mut Links, key: String, value: Value) {
    if l.state.get(&key) == Some(&value) {
        return;
    }
    let msg = json!({ "t": "state", "key": key, "value": value });
    l.state.insert(key, value);
    for k in l.links.values_mut() {
        if let Some(s) = k.stream.as_mut() {
            if !send_line(s, &msg) {
                let _ = s.shutdown(std::net::Shutdown::Both);
            }
        }
    }
}

/// Shows the name of the monitor at `addr` on its screen for a few seconds (to tell which is which).
#[tauri::command]
pub fn monitor_identify(addr: String) -> Result<(), String> {
    let sock = parse_addr(&addr).ok_or("Indirizzo non valido")?;
    let mut stream = TcpStream::connect_timeout(&sock, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    send_line(&mut stream, &json!({ "t": "hello", "id": instance_id(), "name": computer_name() }));
    send_line(&mut stream, &json!({ "t": "identify" }));
    thread::sleep(Duration::from_millis(200));
    Ok(())
}

// ---------- Files (the videos the monitors download) ----------

#[derive(Deserialize)]
pub struct MediaFile {
    path: String,
    size: Option<u64>,
    #[serde(default)]
    name: String,
}

struct Server {
    port: u16,
    /// Storage path → file on this computer: only these are served.
    files: HashMap<String, PathBuf>,
}

fn server_slot() -> &'static Mutex<Option<Server>> {
    static S: OnceLock<Mutex<Option<Server>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(None))
}

fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    }
}

fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
                if let Some(v) = hex {
                    out.push(v);
                    i += 3;
                    continue;
                }
                out.push(b'%');
            }
            b'+' => out.push(b' '),
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn respond(stream: &mut TcpStream, status: &str, headers: &[(String, String)]) -> bool {
    let mut head = format!("HTTP/1.1 {status}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n");
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).is_ok()
}

// GET /m?p=<storage path>, with Range (a <video> on the monitor plays it from here).
fn serve_file(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(20)));
    let Ok(reader) = stream.try_clone() else { return };
    let mut reader = BufReader::new(reader);
    let mut first = String::new();
    if reader.read_line(&mut first).is_err() {
        return;
    }
    let mut range: Option<(u64, Option<u64>)> = None;
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).unwrap_or(0) == 0 || h.trim().is_empty() {
            break;
        }
        let lower = h.to_ascii_lowercase();
        if let Some(r) = lower.strip_prefix("range:").map(str::trim).and_then(|r| r.strip_prefix("bytes=")) {
            let mut it = r.splitn(2, '-');
            let a = it.next().and_then(|x| x.trim().parse::<u64>().ok());
            let b = it.next().and_then(|x| x.trim().split(',').next()?.trim().parse::<u64>().ok());
            if let Some(a) = a {
                range = Some((a, b));
            }
        }
    }
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    let path = target.strip_prefix("/m?p=").map(url_decode);
    let local = path.as_ref().and_then(|p| server_slot().lock().as_ref().and_then(|s| s.files.get(p).cloned()));
    let (Some(path), Some(local)) = (path, local) else {
        respond(&mut stream, "404 Not Found", &[("Content-Length".into(), "0".into())]);
        return;
    };
    let Ok(mut file) = File::open(&local) else {
        respond(&mut stream, "404 Not Found", &[("Content-Length".into(), "0".into())]);
        return;
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let ctype = content_type(&path).to_string();
    let (start, end, status) = match range {
        Some((a, b)) if a < size => (a, b.unwrap_or(size - 1).min(size - 1), "206 Partial Content"),
        Some(_) => {
            respond(&mut stream, "416 Range Not Satisfiable", &[("Content-Range".into(), format!("bytes */{size}")), ("Content-Length".into(), "0".into())]);
            return;
        }
        None => (0, size.saturating_sub(1), "200 OK"),
    };
    let len = if size == 0 { 0 } else { end - start + 1 };
    let mut headers = vec![("Content-Type".into(), ctype), ("Content-Length".into(), len.to_string()), ("Accept-Ranges".into(), "bytes".into())];
    if range.is_some() {
        headers.push(("Content-Range".into(), format!("bytes {start}-{end}/{size}")));
    }
    if !respond(&mut stream, status, &headers) || method == "HEAD" || len == 0 {
        return;
    }
    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }
    let mut left = len;
    let mut buf = vec![0u8; 256 * 1024];
    while left > 0 {
        let want = left.min(buf.len() as u64) as usize;
        match file.read(&mut buf[..want]) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if stream.write_all(&buf[..n]).is_err() {
                    break;
                }
                left -= n as u64;
            }
        }
    }
}

fn start_server() -> Result<u16, String> {
    let listener = TcpListener::bind(("0.0.0.0", MEDIA_PORT))
        .or_else(|_| TcpListener::bind(("0.0.0.0", 0)))
        .map_err(|e| format!("Monitor in rete: file non condivisibili ({e})"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            thread::spawn(move || serve_file(stream));
        }
    });
    Ok(port)
}

/// The videos (and the picture of the setlist) the monitors may download or play from here:
/// [{ path, size, name }] with `path` the storage path, the same the player uses. Only the
/// ones already on this computer are offered; published to the monitors as part "media".
#[tauri::command]
pub fn monitor_media(app: AppHandle, files: Vec<MediaFile>) -> Result<Value, String> {
    let port = {
        let mut slot = server_slot().lock();
        if slot.is_none() {
            *slot = Some(Server { port: start_server()?, files: HashMap::new() });
        }
        slot.as_ref().map(|s| s.port).unwrap_or(MEDIA_PORT)
    };
    let mut served = HashMap::new();
    let mut list = Vec::new();
    for f in files {
        let Ok(local) = crate::media::local_path(&app, &f.path) else { continue };
        let Some(len) = std::fs::metadata(&local).ok().map(|m| m.len()) else { continue };
        if f.size.is_some_and(|s| s != len) {
            continue;
        }
        if served.insert(f.path.clone(), local).is_none() {
            list.push(json!({ "path": f.path, "size": len, "name": f.name }));
        }
    }
    if let Some(s) = server_slot().lock().as_mut() {
        s.files = served;
    }
    let value = json!({ "port": port, "files": list });
    publish(&mut links_slot().lock(), "media".into(), value.clone());
    Ok(value)
}
