//! What the tray menu says about hostd. It shows and controls, and approves nothing: a menu has no room for the whole
//! call (C-13). So it names the command that shows it.
use crate::hostd::{Agents, Budget, FailedVersion, Failure, Overview};
use crate::service::Service;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct View {
    pub node: String,
    pub agents: String,
    pub budget: String,
    pub waiting: String,
    pub start: Entry,
    pub stop: Entry,
    /// Stop ends whatever the service runs, because this app sees no hostd that it could ask.
    pub stops_service: bool,
    pub at_login: Entry,
    pub is_at_login: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub label: String,
    pub enabled: bool,
}

fn entry(label: &str, blocked: Option<&str>) -> Entry {
    Entry {
        label: blocked.map_or(label.to_owned(), |why| format!("{label} ({why})")),
        enabled: blocked.is_none(),
    }
}

impl View {
    /// Also says which update did not work, and why.
    pub fn with_failed(mut self, failed: Option<&FailedVersion>) -> View {
        if let Some(FailedVersion { version, code }) = failed {
            let why = code.as_deref().unwrap_or("it did not start");
            self.node = format!("{} (version {version} failed: {why})", self.node);
        }
        self
    }
}

/// Before the app has looked for the first time.
pub fn unknown() -> View {
    let mut view = view(&Err(Failure::NoAnswer), &Service::NotInstalled);
    view.node = "hostd: looking for it".to_owned();
    let wait = Some("one moment");
    view.start = entry(START, wait);
    view.at_login = entry(AT_LOGIN, wait);
    view
}

const START: &str = "Start";
const STOP: &str = "Stop";
const STOP_SERVICE: &str = "Stop the service";
const AT_LOGIN: &str = "Start with my session";

pub fn view(state: &Result<Overview, Failure>, service: &Service) -> View {
    let unit = match service {
        Service::Installed(unit) => Ok(unit),
        Service::Unsupported => Err("not on this system yet"),
        Service::NoSystemd => Err("no systemd for this user"),
        Service::NoScheduler => Err("the task scheduler does not answer"),
        Service::NotInstalled => Err("the service is not installed"),
    };
    let is_active = unit.is_ok_and(|unit| unit.is_active);
    let failed_with = unit.ok().and_then(|unit| unit.failed_with);

    let start_blocked = match (state, unit) {
        (Ok(_), _) => Some("it runs"),
        (_, Err(why)) => Some(why),
        (Err(Failure::NotRunning), Ok(_)) if is_active => {
            Some("the service is starting, or has another data directory")
        }
        (Err(Failure::NotRunning), Ok(_)) => None,
        (Err(Failure::Starting), Ok(_)) => Some("it is starting or stopping"),
        // Another hostd in the same place would not help.
        (Err(_), Ok(_)) => Some("see above"),
    };
    let stops_service = state.is_err() && is_active;
    let stop_blocked = (state.is_err() && !is_active).then_some("it does not run");
    let login_blocked = match unit {
        Err(why) => Some(why),
        Ok(unit) if unit.at_login.is_none() => Some("the service does not allow it"),
        Ok(_) => None,
    };
    let seen = state.as_ref().ok();
    View {
        node: node_line(state, failed_with),
        agents: seen.map_or("Agents: not known".to_owned(), |seen| {
            agents_line(&seen.status.agents)
        }),
        budget: seen.map_or("Budget: not known".to_owned(), |seen| {
            budget_line(seen.status.budget.as_ref())
        }),
        waiting: seen.map_or("Waiting for you: not known".to_owned(), waiting_line),
        start: entry(START, start_blocked),
        stop: entry(
            if stops_service { STOP_SERVICE } else { STOP },
            stop_blocked,
        ),
        stops_service,
        at_login: entry(AT_LOGIN, login_blocked),
        is_at_login: unit.is_ok_and(|unit| unit.at_login == Some(true)),
    }
}

fn node_line(state: &Result<Overview, Failure>, failed_with: Option<i32>) -> String {
    let failure = match state {
        Ok(seen) => return format!("hostd: running, version {}", seen.status.host_version),
        Err(failure) => failure,
    };
    let text = match (failure, failed_with) {
        (Failure::NotRunning, Some(78)) => "stopped, a setting is wrong (code 78)",
        (Failure::NotRunning, Some(code)) => {
            return format!("hostd: stopped after failing (code {code})");
        }
        (Failure::NotRunning, None) => "not running",
        (Failure::Starting, _) => "starting or stopping",
        (Failure::TooOld, _) => "too old for this app",
        (Failure::TooNew, _) => "too new for this app",
        (Failure::WrongKey, _) => "another program answers in its place",
        (Failure::UnsafeDirectory, _) => "others can change its data directory",
        (Failure::NoAnswer, _) => "does not answer",
        (Failure::BadAnswer, _) => "gives answers that this app cannot read",
        (Failure::Refused(_), _) => "refuses to tell its state",
    };
    format!("hostd: {text}")
}

fn agents_line(agents: &Agents) -> String {
    match agents {
        Agents::Ready => "Agents: can start".to_owned(),
        Agents::Unavailable(why) => {
            format!("Agents: cannot start ({}), see hn status", why.as_str())
        }
    }
}

/// The part of a limit that is left, in whole cents and never more than there is.
fn left(limit: f64, spent: f64) -> String {
    // Rounds away what is only an error of the sum, as `hn status` does.
    let cents = ((limit - spent) * 100.0 + 1e-6).floor().max(0.0);
    format!("${:.2}", cents / 100.0)
}

fn budget_line(budget: Option<&Budget>) -> String {
    let Some(Budget { week, window }) = budget else {
        return "Budget: hostd does not tell".to_owned();
    };
    let is_set = |limit: &Option<f64>| limit.filter(|limit| *limit > 0.0);
    let (Some(of_window), Some(of_week)) = (is_set(&window.limit_usd), is_set(&week.limit_usd))
    else {
        return "Budget: not set, so paid models are off".to_owned();
    };
    // While no window is open, the next paid call opens one with the whole limit.
    let spent = window.resets_at.as_ref().map_or(0.0, |_| window.spent_usd);
    format!(
        "Budget: {} left for 8 hours, {} for the week",
        left(of_window, spent),
        left(of_week, week.spent_usd)
    )
}

fn waiting_line(seen: &Overview) -> String {
    let (Some(approvals), Some(questions)) = (seen.approvals, seen.questions) else {
        return "Waiting for you: not known".to_owned();
    };
    let part = |count: usize, name: &str| {
        let s = if count == 1 { "" } else { "s" };
        (count > 0).then(|| format!("{count} {name}{s} (hn {name}s)"))
    };
    let parts = [part(approvals, "approval"), part(questions, "question")];
    let parts: Vec<_> = parts.into_iter().flatten().collect();
    if parts.is_empty() {
        return "Waiting for you: nothing".to_owned();
    }
    format!("Waiting for you: {}", parts.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hostd::Status;
    use crate::service::Unit;
    use serde_json::json;

    fn running(agents: serde_json::Value, budget: serde_json::Value) -> Overview {
        Overview {
            status: Status {
                host_version: "0.1.0".to_owned(),
                agents: serde_json::from_value(agents).unwrap(),
                budget: serde_json::from_value(budget).unwrap(),
            },
            approvals: Some(0),
            questions: Some(0),
        }
    }

    fn budget(window: serde_json::Value, spent: f64, is_open: bool, week: f64) -> String {
        let resets_at = is_open.then_some("2026-01-05T16:00:00Z");
        let budget = json!({
            "window": { "limit_usd": window, "spent_usd": spent, "resets_at": resets_at },
            "week": { "limit_usd": 3, "spent_usd": week, "resets_at": "2026-01-12T00:00:00Z" }
        });
        budget_line(
            running(json!({ "status": "ready" }), budget)
                .status
                .budget
                .as_ref(),
        )
    }

    fn unit(is_active: bool, failed_with: Option<i32>, at_login: Option<bool>) -> Service {
        Service::Installed(Unit {
            is_active,
            failed_with,
            at_login,
        })
    }

    #[test]
    fn it_says_what_a_running_hostd_can_do() {
        let mut seen = running(json!({ "status": "ready" }), json!(null));
        let now = view(&Ok(seen.clone()), &unit(true, None, Some(true)));
        assert_eq!(now.node, "hostd: running, version 0.1.0");
        assert_eq!(now.agents, "Agents: can start");
        assert_eq!(now.waiting, "Waiting for you: nothing");
        assert_eq!((now.start.enabled, now.stop.enabled), (false, true));
        assert!(now.at_login.enabled && now.is_at_login);

        let cannot = json!({ "status": "unavailable", "code": "jail.userns_blocked" });
        seen.status = running(cannot, json!(null)).status;
        // Also one that someone started in a terminal can be stopped.
        let now = view(&Ok(seen), &Service::NotInstalled);
        let expected = "Agents: cannot start (jail.userns_blocked), see hn status";
        assert_eq!(now.agents, expected);
        assert!(now.stop.enabled && !now.at_login.enabled);
    }

    #[test]
    fn it_names_the_version_that_failed_beside_the_one_that_runs() {
        let seen = Ok(running(json!({ "status": "ready" }), json!(null)));
        let failed = FailedVersion {
            version: "0.2.0".to_owned(),
            code: Some("store.rolled_back".to_owned()),
        };
        let now = view(&seen, &unit(true, None, Some(true))).with_failed(Some(&failed));
        let expected = "hostd: running, version 0.1.0 (version 0.2.0 failed: store.rolled_back)";
        assert_eq!(now.node, expected);
        let now = view(&seen, &unit(true, None, Some(true))).with_failed(None);
        assert_eq!(now.node, "hostd: running, version 0.1.0");
    }

    #[test]
    fn c_13_it_names_the_command_for_what_waits() {
        let mut seen = running(json!({ "status": "ready" }), json!(null));
        (seen.approvals, seen.questions) = (Some(2), Some(1));
        let expected = "Waiting for you: 2 approvals (hn approvals), 1 question (hn questions)";
        assert_eq!(waiting_line(&seen), expected);
        seen.approvals = Some(0);
        assert_eq!(
            waiting_line(&seen),
            "Waiting for you: 1 question (hn questions)"
        );
        seen.questions = None;
        assert_eq!(waiting_line(&seen), "Waiting for you: not known");
    }

    #[test]
    fn it_never_says_more_budget_than_is_left() {
        let line =
            |window, week| format!("Budget: ${window} left for 8 hours, ${week} for the week");
        assert_eq!(budget(json!(1), 0.255, true, 0.255), line("0.74", "2.74"));
        assert_eq!(budget(json!(1.1), 0.0, true, 3.01), line("1.10", "0.00"));
        assert_eq!(budget(json!(1), 0.9, false, 0.0), line("1.00", "3.00"));
        let off = "Budget: not set, so paid models are off";
        assert_eq!(budget(json!(null), 0.0, false, 0.0), off);
        assert_eq!(budget(json!(0), 0.0, false, 0.0), off);
        assert_eq!(budget_line(None), "Budget: hostd does not tell");
    }

    #[test]
    fn it_starts_hostd_only_where_none_is() {
        let stopped = unit(false, None, Some(false));
        let now = view(&Err(Failure::NotRunning), &stopped);
        assert_eq!(now.node, "hostd: not running");
        assert_eq!(now.start, entry("Start", None));
        assert_eq!(now.stop.label, "Stop (it does not run)");
        assert!(now.at_login.enabled && !now.is_at_login);
        for failure in [
            Failure::Starting,
            Failure::TooOld,
            Failure::TooNew,
            Failure::WrongKey,
            Failure::UnsafeDirectory,
            Failure::NoAnswer,
            Failure::BadAnswer,
        ] {
            let now = view(&Err(failure), &stopped);
            assert!(!now.start.enabled && !now.stop.enabled, "{failure:?}");
        }
    }

    #[test]
    fn it_says_so_when_stop_is_for_the_service_and_not_for_the_hostd_it_sees() {
        let active = unit(true, None, Some(true));
        // The unit has another data directory, or its hostd hangs.
        for failure in [Failure::NotRunning, Failure::NoAnswer, Failure::WrongKey] {
            let now = view(&Err(failure), &active);
            assert_eq!(now.stop, entry("Stop the service", None));
            assert!(now.stops_service && !now.start.enabled);
        }
        let seen = running(json!({ "status": "ready" }), json!(null));
        let now = view(&Ok(seen), &active);
        assert_eq!((now.stop, now.stops_service), (entry("Stop", None), false));
    }

    #[test]
    fn it_says_why_it_cannot_start_hostd() {
        let not_running = Err(Failure::NotRunning);
        for (service, why) in [
            (Service::Unsupported, "not on this system yet"),
            (Service::NoSystemd, "no systemd for this user"),
            (Service::NoScheduler, "the task scheduler does not answer"),
            (Service::NotInstalled, "the service is not installed"),
        ] {
            let now = view(&not_running, &service);
            assert_eq!(now.start, entry("Start", Some(why)));
            assert_eq!(now.at_login, entry("Start with my session", Some(why)));
        }
        let wrong = view(&not_running, &unit(false, Some(78), Some(true)));
        assert_eq!(wrong.node, "hostd: stopped, a setting is wrong (code 78)");
        assert!(wrong.start.enabled);
        let crashed = view(&not_running, &unit(false, Some(1), None));
        assert_eq!(crashed.node, "hostd: stopped after failing (code 1)");
        assert!(!crashed.at_login.enabled);
    }
}
