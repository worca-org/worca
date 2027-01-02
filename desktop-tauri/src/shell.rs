use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scheme {
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    System,
    Light,
    Dark,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShellState {
    pub mode: Mode,
    pub scheme: Scheme,
    pub rail: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Badge {
    pub count: u32,
    pub dot: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct Prefs {
    pub mode: Mode,
    pub rail: bool,
}

const PREFS_FILE: &str = "window-shell.json";

pub fn read_prefs(dir: &Path) -> Prefs {
    fs::read_to_string(dir.join(PREFS_FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Prefs { mode: Mode::System, rail: false })
}

pub fn write_prefs(dir: &Path, prefs: &Prefs) {
    let _ = fs::create_dir_all(dir);
    if let Ok(text) = serde_json::to_string(prefs) {
        let _ = fs::write(dir.join(PREFS_FILE), text + "\n");
    }
}

pub fn scheme_of(mode: Mode, system_dark: bool) -> Scheme {
    match mode {
        Mode::Dark => Scheme::Dark,
        Mode::System if system_dark => Scheme::Dark,
        _ => Scheme::Light,
    }
}

pub fn background(scheme: &Scheme) -> tauri::window::Color {
    match scheme {
        Scheme::Light => tauri::window::Color(0xF1, 0xF1, 0xEF, 0xFF),
        Scheme::Dark => tauri::window::Color(0, 0, 0, 0xFF),
    }
}

impl Badge {
    pub fn valid(&self) -> bool {
        self.count <= 99_999
    }

    pub fn label(&self) -> Option<String> {
        match (self.count, self.dot) {
            (0, false) => None,
            (0, true) => Some("•".into()),
            (n, _) => Some(n.to_string()),
        }
    }

    pub fn tooltip(&self) -> String {
        match (self.count, self.dot) {
            (0, false) => "Worca".into(),
            (0, true) => "Worca — unread schedule problems".into(),
            (1, _) => "Worca — 1 run needs you".into(),
            (n, _) => format!("Worca — {n} runs need you"),
        }
    }
}

pub fn init_script(chrome: &str, css: Option<&str>) -> String {
    include_str!("shim.js")
        .replace("__CHROME__", chrome)
        .replace("__CSS__", &serde_json::to_string(&css).unwrap_or_else(|_| "null".into()))
        .replace("__PRELOAD__", include_str!("../../desktop/preload.cjs"))
}
