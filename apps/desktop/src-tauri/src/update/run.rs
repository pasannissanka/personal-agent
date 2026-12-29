//! The part that needs Tauri's updater. It checks the signature, and that the signed version is the announced one.
use std::time::Duration;

use tauri::plugin::TauriPlugin;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::{Config, Error, Update, UpdaterExt};

/// A server that says nothing for so long is gone. A download may take longer.
const ANSWER: Duration = Duration::from_secs(30);

pub fn plugin<R: Runtime>() -> TauriPlugin<R, Config> {
    tauri_plugin_updater::Builder::new().build()
}

/// Whether one of our installers put this app here, so that a newer one can replace it.
pub fn can_install() -> bool {
    matches!(bundle_type(), Some(BundleType::Deb | BundleType::Nsis))
}

/// A newer version, if one is announced. Nothing of what the server says here is proven yet.
/// `https_only` holds for the download and for every redirect too. Only a test passes false.
pub async fn look<R: Runtime>(
    app: &AppHandle<R>,
    https_only: bool,
) -> Result<Option<Update>, Error> {
    app.updater_builder()
        .configure_client(move |client| client.https_only(https_only).read_timeout(ANSWER))
        .build()?
        .check()
        .await
}

/// Downloads it, checks it, and only then starts the installer. On Windows the app ends here, and the installer starts
/// it again. On Linux the caller does that.
pub async fn install(update: &Update) -> Result<(), Error> {
    let package = update.download(|_, _| {}, || {}).await?;
    replace(update, &package)
}

#[cfg(not(target_os = "linux"))]
fn replace(update: &Update, package: &[u8]) -> Result<(), Error> {
    update.install(package)
}

/// Not Tauri's own way: after a "no" to the administrator's question it asks for the password in a window of its own.
#[cfg(target_os = "linux")]
fn replace(_: &Update, package: &[u8]) -> Result<(), Error> {
    use std::os::unix::fs::PermissionsExt;
    // The file is checked already, so nobody else may change it.
    let folder = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()?;
    let file = folder.path().join("home-node.deb");
    std::fs::write(&file, package)?;
    let status = std::process::Command::new("/usr/bin/pkexec")
        .args(["/usr/bin/dpkg", "--install"])
        .arg(&file)
        .status()?;
    let is_done = status.success();
    is_done.then_some(()).ok_or(Error::PackageInstallFailed)
}
