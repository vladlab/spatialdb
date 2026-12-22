// The drop helper (src/helper.rs, HELPER-BRIEF.md): a small window files are dropped on.
// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The same WebKitGTK default as the desktop client (src/main.rs says why): a blank
    // window on some GPU/driver combinations otherwise. This window is a list and a
    // form; what the renderer costs does not matter here.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    spatialdb_desktop_lib::helper::run()
}
