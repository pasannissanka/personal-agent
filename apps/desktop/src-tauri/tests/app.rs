//! Starts the real app. Needs a screen, and on Linux a session bus without a tray of its own:
//! `dbus-run-session -- xvfb-run cargo test -p hn-desktop --features app`.
mod support;

use support::{App, WAIT};

#[test]
fn c_15_the_commands_of_the_app_need_a_capability() {
    let file = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/gen/schemas/acl-manifests.json"
    );
    let manifests: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(file).expect("the build writes it")).unwrap();
    // Without an entry Tauri lets the pages call any command of the app.
    let permissions = &manifests["__app-acl__"]["permissions"];
    let names: Vec<_> = permissions
        .as_object()
        .expect("the app's own")
        .keys()
        .collect();
    assert_eq!(names, ["hostd", "open-setup", "setup"]);
    for name in names {
        let command = name.replace('-', "_");
        let commands = &permissions[name]["commands"];
        let expected = serde_json::json!({ "allow": [command], "deny": [] });
        assert_eq!(commands, &expected);
    }
}

// One test: the app allows one instance for each user.
#[test]
fn one_instance_with_a_tray_and_a_menu() {
    #[cfg(target_os = "linux")]
    let tray = support::tray::Tray::new();

    // No hostd is there. That must not hold the app.
    let nowhere = std::env::temp_dir().join("hn-app-without-hostd");
    // And no systemd of the machine, on a runner that has one.
    let path = support::path_with_systemctl("echo LoadState=not-found");
    let env = [("PATH", path.as_os_str())];
    let mut app = App::start(&nowhere, &env);
    // Until there is a real key (C-22).
    app.expect("update.off");
    app.expect("tray.ready");
    app.expect("window.main.shown");
    app.expect("node.not_running");

    // Starting it again opens the window of the first, also where a desktop shows no tray.
    let mut second = App::start(&nowhere, &env);
    assert!(second.end().success());
    assert!(
        second.events.recv_timeout(WAIT).is_err(),
        "it did nothing itself"
    );
    app.expect("window.main.shown");

    #[cfg(target_os = "linux")]
    {
        // Without a hostd, and here without a service that could start it. The last entry changes last.
        let menu = tray.wait_for(&[
            "hostd: not running",
            "Start with my session (the service is not installed)",
        ]);
        let expected = [
            "hostd: not running",
            "Agents: not known",
            "Budget: not known",
            "Waiting for you: not known",
            "Open Home Node",
            "About Home Node",
            "Start (the service is not installed)",
            "Stop (it does not run)",
            "An agent that is working now would be cut off",
            "Stop now",
            "Start with my session (the service is not installed)",
            "Updates (off in this build)",
            "Quit",
        ];
        assert_eq!(menu.labels(), expected);
        for (label, enabled) in expected.iter().zip([
            false, false, false, false, true, true, false, false, false, true, false, false, true,
        ]) {
            assert_eq!(menu.entry(label).enabled, enabled, "{label}");
        }
        menu.click("Open Home Node");
        app.expect("window.main.shown");
        menu.click("About Home Node");
        app.expect("window.about.shown");
        menu.click("Quit");
        app.expect("app.ended");
        assert!(app.end().success());
    }
    #[cfg(not(target_os = "linux"))]
    assert!(
        app.child.try_wait().expect("a status").is_none(),
        "it still runs"
    );
}
