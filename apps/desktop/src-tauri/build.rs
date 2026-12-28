fn main() {
    // No command of the app exists. With this list a new one is refused until it is named here and allowed by a
    // capability (C-15).
    #[cfg(feature = "app")]
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[])),
    )
    .expect("tauri.conf.json, the icons and the page");
}
