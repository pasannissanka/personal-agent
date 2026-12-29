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

/// Not Tauri's own way: that leaves the package in a file while the administrator is asked, where another program of
/// the user could change it, and after a "no" it asks for the password in a window of its own.
#[cfg(target_os = "linux")]
fn replace(_: &Update, package: &[u8]) -> Result<(), Error> {
    let status = std::process::Command::new("/usr/bin/pkexec")
        .args(["/usr/bin/dpkg", "--install", "/proc/self/fd/0"])
        .stdin(sealed(package)?)
        .status()?;
    let is_done = status.success();
    is_done.then_some(()).ok_or(Error::PackageInstallFailed)
}

/// The package in memory, as a file that nobody can change any more, this program included.
#[cfg(target_os = "linux")]
fn sealed(package: &[u8]) -> std::io::Result<std::fs::File> {
    use rustix::fs::{MemfdFlags, memfd_create};
    use rustix::io::Errno;
    use std::io::Write;
    let create = |flags| memfd_create("home-node.deb", flags | MemfdFlags::CLOEXEC);
    // Some systems allow only files that can never be run, and an older kernel does not know the word.
    let file = match create(MemfdFlags::NOEXEC_SEAL) {
        Err(Errno::INVAL) => create(MemfdFlags::ALLOW_SEALING),
        file => file,
    };
    let mut file = std::fs::File::from(file?);
    file.write_all(package)?;
    seal(file, package)
}

/// Compares after the seal: before it, another program of the user could write to the file.
#[cfg(target_os = "linux")]
fn seal(mut file: std::fs::File, package: &[u8]) -> std::io::Result<std::fs::File> {
    use rustix::fs::{SealFlags, fcntl_add_seals};
    use std::io::{Error, Read, Seek};
    let seals = SealFlags::WRITE | SealFlags::GROW | SealFlags::SHRINK | SealFlags::SEAL;
    fcntl_add_seals(&file, seals)?;
    let mut held = Vec::with_capacity(package.len() + 1);
    file.rewind()?;
    file.read_to_end(&mut held)?;
    if held != package {
        return Err(Error::other("the package has changed"));
    }
    Ok(file)
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::fd::AsRawFd;
    use std::process::Command;

    #[test]
    fn c_22_nobody_changes_the_package_after_the_check() {
        let mut file = sealed(b"checked").unwrap();
        assert!(file.write_all(b"other").is_err());
        assert!(file.set_len(0).is_err());
        // Another program of the user can open it, and not write either.
        let path = format!("/proc/{}/fd/{}", std::process::id(), file.as_raw_fd());
        let mut again = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        assert!(again.write_all(b"other").is_err());
        // As dpkg reads it, and more than once.
        let read = Command::new("cat")
            .args(["/proc/self/fd/0", "/proc/self/fd/0"])
            .stdin(file)
            .output()
            .unwrap();
        assert_eq!(read.stdout, b"checkedchecked");
    }

    #[test]
    fn c_22_a_package_that_was_changed_before_the_seal_is_refused() {
        use rustix::fs::{MemfdFlags, memfd_create};
        for held in ["checked", "chEcked", "checked and more", "check"] {
            let file = memfd_create("test", MemfdFlags::ALLOW_SEALING).unwrap();
            let mut file = std::fs::File::from(file);
            file.write_all(held.as_bytes()).unwrap();
            assert_eq!(seal(file, b"checked").is_ok(), held == "checked", "{held}");
        }
    }
}
