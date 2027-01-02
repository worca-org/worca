use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;

pub const PREFERRED_PORT: u16 = 4317;
const READY_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_TIMEOUT: Duration = Duration::from_secs(40);
const TAIL_BYTES: usize = 64 * 1024;
const PATH_MARK: &str = "__WORCA_PATH__";

pub struct Found {
    pub url: String,
}

pub struct Runtime {
    pub node: PathBuf,
    pub server_root: PathBuf,
}

pub struct StartError {
    pub message: String,
    pub stderr_tail: String,
    pub port_busy: bool,
}

pub struct Handle {
    child: Mutex<Child>,
    pub pid: u32,
    pub url: Mutex<String>,
    exited: AtomicBool,
    pub stopping: AtomicBool,
}

fn env_text(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

pub fn home_dir() -> PathBuf {
    env_text("HOME").or_else(|| env_text("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

pub fn store_dir(home: &Path) -> PathBuf {
    let base = env_text("WORCA_HOME").map(PathBuf::from).or_else(|| {
        let file = match env_text("WORCA_SETTINGS_FILE") {
            Some(p) => home.join(p.trim()),
            None => home.join(".worca-cc").join("settings.json"),
        };
        let text = fs::read_to_string(file).ok()?;
        let settings: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
        settings.get("root")?.as_str().filter(|r| !r.trim().is_empty()).map(PathBuf::from)
    });
    let base = base.unwrap_or_else(|| home.to_path_buf());
    std::path::absolute(&base).unwrap_or(base).join(".worca-cc")
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(timeout)).proxy(None).build().into()
}

fn health_pid(url: &str) -> Option<u64> {
    let mut res = agent(Duration::from_millis(1500)).get(format!("{url}/api/health")).call().ok()?;
    let body: Value = serde_json::from_str(&res.body_mut().read_to_string().ok()?).ok()?;
    (body.get("name")?.as_str()? == "@worca/app").then(|| body.get("pid").and_then(Value::as_u64)).flatten()
}

fn instance_file(store: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(store.join("ui.json")).ok()?).ok()
}

pub fn probe_url(host: &str, port: u64) -> String {
    match host {
        "" | "0.0.0.0" | "::" => format!("http://127.0.0.1:{port}"),
        "::1" | "localhost" => format!("http://localhost:{port}"),
        h if h.contains(':') && !h.starts_with('[') => format!("http://[{h}]:{port}"),
        h => format!("http://{h}:{port}"),
    }
}

fn from_instance_file(store: &Path) -> Option<Found> {
    let file = instance_file(store)?;
    let pid = file.get("pid")?.as_u64().filter(|p| *p > 0)?;
    let port = file.get("port")?.as_u64().filter(|p| (1..=65535).contains(p))?;
    let url = probe_url(file.get("host").and_then(Value::as_str).unwrap_or(""), port);
    (health_pid(&url)? == pid).then_some(Found { url })
}

pub fn find_running(store: &Path) -> Option<Found> {
    if let Some(hit) = from_instance_file(store) {
        return Some(hit);
    }
    health_pid(&format!("http://127.0.0.1:{PREFERRED_PORT}"))?;
    for _ in 0..12 {
        thread::sleep(Duration::from_millis(250));
        if let Some(hit) = from_instance_file(store) {
            return Some(hit);
        }
    }
    None
}

pub fn choose_port() -> u16 {
    if TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).is_ok() { PREFERRED_PORT } else { 0 }
}

fn merge_path(first: &str, second: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for part in first.split(':').chain(second.split(':')) {
        if !part.is_empty() && !out.contains(&part) {
            out.push(part);
        }
    }
    out.join(":")
}

fn parse_login_path(text: &str) -> Option<String> {
    let end = text.rfind(PATH_MARK)?;
    let start = text[..end].rfind(PATH_MARK)? + PATH_MARK.len();
    let value = text[start..end].trim();
    (!value.is_empty() && !value.contains(['\r', '\n'])).then(|| value.to_string())
}

#[cfg(windows)]
pub fn login_path(_home: &Path) -> Option<String> {
    None
}

#[cfg(unix)]
pub fn login_path(home: &Path) -> Option<String> {
    let fallback = || {
        let dirs = ["/opt/homebrew/bin".into(), "/usr/local/bin".into(), home.join(".local/bin").display().to_string()];
        dirs.iter().filter(|d| Path::new(d).exists()).cloned().collect::<Vec<String>>().join(":")
    };
    let default = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
    let shell = env_text("SHELL").filter(|s| s.starts_with('/')).unwrap_or_else(|| default.into());
    let script = format!("printf '\\n{PATH_MARK}%s{PATH_MARK}\\n' \"$PATH\"");
    let spawned = Command::new(shell).args(["-ilc", &script]).env("TERM", "dumb").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let Ok(mut child) = spawned else { return Some(fallback()) };
    let Some(mut out) = child.stdout.take() else { return Some(fallback()) };
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut text = Vec::new();
        let _ = out.read_to_end(&mut text);
        let _ = tx.send(String::from_utf8_lossy(&text).into_owned());
    });
    let text = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
    let _ = child.kill();
    let _ = child.wait();
    Some(parse_login_path(&text).unwrap_or_else(fallback))
}

pub fn open_log(data_dir: &Path, same_start: bool) -> (Option<File>, PathBuf) {
    let dir = data_dir.join("logs");
    let path = dir.join("server.log");
    let _ = fs::create_dir_all(&dir);
    if !same_start {
        let _ = fs::rename(&path, dir.join("server.prev.log"));
    }
    (File::options().create(true).append(true).open(&path).ok(), path)
}

fn ready_url(line: &str) -> Option<String> {
    let rest = line.split_once("[worca-ui] listening on ")?.1;
    let (url, _) = rest.split_once(" (bound to ")?;
    url.starts_with("http://").then(|| url.to_string())
}

pub fn start(runtime: &Runtime, port: u16, login: Option<&str>, home: &Path, log: Option<File>, on_spawn: impl FnOnce(&Arc<Handle>)) -> Result<Arc<Handle>, StartError> {
    let fail = |message: String, stderr_tail: String| {
        let port_busy = stderr_tail.contains("[worca-ui] port ") && stderr_tail.contains(" is already in use");
        StartError { message, stderr_tail, port_busy }
    };
    let mut cmd = Command::new(&runtime.node);
    cmd.arg("--disable-warning=ExperimentalWarning")
        .arg(runtime.server_root.join("ui").join("server.mjs"))
        .current_dir(home)
        .env("PORT", port.to_string())
        .env("WORCA_DESKTOP", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(login) = login {
        cmd.env("PATH", merge_path(login, &std::env::var("PATH").unwrap_or_default()));
    }
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    let mut child = cmd.spawn().map_err(|e| fail(format!("worca server could not start: {e}"), String::new()))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let handle = Arc::new(Handle { pid: child.id(), child: Mutex::new(child), url: Mutex::new(String::new()), exited: AtomicBool::new(false), stopping: AtomicBool::new(false) });
    on_spawn(&handle);

    let (ready_tx, ready_rx) = mpsc::channel();
    if let Some(out) = stdout {
        let mut log = log.as_ref().and_then(|l| l.try_clone().ok());
        thread::spawn(move || {
            let mut reader = BufReader::new(out);
            let mut line = Vec::new();
            while matches!(reader.read_until(b'\n', &mut line), Ok(n) if n > 0) {
                if let Some(l) = log.as_mut() {
                    let _ = l.write_all(&line);
                }
                if let Some(url) = ready_url(&String::from_utf8_lossy(&line)) {
                    let _ = ready_tx.send(url);
                }
                line.clear();
            }
        });
    }
    let tail = Arc::new(Mutex::new(Vec::<u8>::new()));
    if let Some(mut err) = stderr {
        let tail = tail.clone();
        let mut log = log;
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = err.read(&mut buf) {
                if n == 0 {
                    break;
                }
                if let Some(l) = log.as_mut() {
                    let _ = l.write_all(&buf[..n]);
                }
                let mut t = tail.lock().unwrap();
                t.extend_from_slice(&buf[..n]);
                let over = t.len().saturating_sub(TAIL_BYTES);
                t.drain(..over);
            }
        });
    }
    let tail_text = || String::from_utf8_lossy(&tail.lock().unwrap()).into_owned();

    let deadline = Instant::now() + READY_TIMEOUT;
    let mut url: Option<String> = None;
    loop {
        if let Some(code) = handle.exit_code() {
            thread::sleep(Duration::from_millis(200));
            return Err(fail(format!("worca server exited with {code} before it was ready"), tail_text()));
        }
        if url.is_none() {
            url = ready_rx.recv_timeout(Duration::from_millis(50)).ok();
        }
        if let Some(u) = &url {
            match health_pid(u) {
                Some(pid) if pid == u64::from(handle.pid) => {
                    *handle.url.lock().unwrap() = u.clone();
                    return Ok(handle);
                }
                Some(pid) => {
                    handle.stop(None);
                    return Err(fail(format!("the worca server on {u} is process {pid}, not the one this app started ({})", handle.pid), tail_text()));
                }
                None => thread::sleep(Duration::from_millis(100)),
            }
        }
        if Instant::now() > deadline {
            handle.stop(None);
            return Err(fail("worca server was not ready after 60 s".into(), tail_text()));
        }
    }
}

impl Handle {
    pub fn exit_code(&self) -> Option<String> {
        let status = self.child.lock().unwrap().try_wait().ok()??;
        self.exited.store(true, Ordering::SeqCst);
        Some(status.to_string())
    }

    fn exited_within(&self, limit: Duration) -> bool {
        let end = Instant::now() + limit;
        while self.exit_code().is_none() {
            if Instant::now() > end {
                return false;
            }
            thread::sleep(Duration::from_millis(50));
        }
        true
    }

    fn ask_to_shut_down(&self, store: &Path) -> bool {
        let url = self.url.lock().unwrap().clone();
        let Some(file) = instance_file(store) else { return false };
        let Some(token) = file.get("token").and_then(Value::as_str) else { return false };
        if url.is_empty() || file.get("pid").and_then(Value::as_u64) != Some(u64::from(self.pid)) {
            return false;
        }
        agent(Duration::from_secs(5))
            .post(format!("{url}/api/shutdown"))
            .header("authorization", format!("Bearer {token}"))
            .send_empty()
            .is_ok_and(|r| r.status() == 202)
    }

    fn terminate(&self) {
        #[cfg(unix)]
        unsafe {
            libc::kill(self.pid as libc::pid_t, libc::SIGTERM);
        }
        #[cfg(windows)]
        let _ = self.child.lock().unwrap().kill();
    }

    pub fn stop(&self, store: Option<&Path>) {
        self.stopping.store(true, Ordering::SeqCst);
        if self.exited.load(Ordering::SeqCst) || self.exit_code().is_some() {
            return;
        }
        if !store.is_some_and(|s| self.ask_to_shut_down(s)) {
            self.terminate();
        }
        if !self.exited_within(STOP_TIMEOUT) {
            let _ = self.child.lock().unwrap().kill();
            self.exited_within(Duration::from_secs(5));
        }
    }
}
