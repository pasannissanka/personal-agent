fn main() {
    #[cfg(feature = "app")]
    tauri_build::build();
    // Windows starts a program that links Tauri only when its manifest asks for these controls. Tauri gives one to the
    // app but not to a test.
    #[cfg(all(feature = "app", windows))]
    for argument in [
        "/MANIFEST:EMBED",
        "/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' \
         processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'",
    ] {
        println!("cargo:rustc-link-arg-tests={argument}");
    }
}
