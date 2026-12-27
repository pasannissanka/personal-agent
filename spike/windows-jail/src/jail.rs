//! `launch` (as the user of hostd, no administrator) and `inner` (as the sandbox user), like hn-jail's two steps on
//! Linux. Variants, each with the job object:
//!   user   sandbox user and its network filters, with the user's own token
//!   write  the same with a write-restricted token (ADR-0017)
//!   full   the same with a fully restricted token
//!   strict write-restricted, without the logon SID that Windows takes over from the session of hostd
//!   appc   no sandbox user: an AppContainer without capabilities, for comparison
use crate::util::*;
use std::{
    ffi::c_void,
    fs, io,
    mem::{size_of, zeroed},
    net::{TcpListener, TcpStream},
    ptr,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Isolation::*, *},
    System::{
        Console::*, JobObjects::*, SystemServices::SE_GROUP_LOGON_ID, Threading::*,
    },
};

pub const JAIL_USER: &str = "hn-jail-trial";
pub const DIR: &str = r"C:\hn-trial";

pub struct Limits {
    pub memory: usize,
    pub processes: u32,
    /// In hundredths of a percent of all processors.
    pub cpu: u32,
}

pub struct Jail {
    pub process: HANDLE,
    pub job: HANDLE,
    pub pid: u32,
}
impl Drop for Jail {
    /// Closing the last handle of the job kills everything in it.
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.job);
            CloseHandle(self.process);
        }
    }
}
impl Jail {
    pub fn wait(&self, ms: u32) -> Option<u32> {
        let mut code = 0;
        unsafe {
            if WaitForSingleObject(self.process, ms) != WAIT_OBJECT_0 {
                return None;
            }
            GetExitCodeProcess(self.process, &mut code);
        }
        Some(code)
    }
}

fn job(limits: &Limits) -> Res<HANDLE> {
    unsafe {
        let job = CreateJobObjectW(ptr::null(), ptr::null());
        if job.is_null() {
            return Err(last());
        }
        let set = |class, value: *const c_void, size: usize| {
            ok(SetInformationJobObject(job, class, value, size as u32))
        };
        let mut basic: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        basic.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        basic.BasicLimitInformation.ActiveProcessLimit = limits.processes;
        basic.JobMemoryLimit = limits.memory;
        set(JobObjectExtendedLimitInformation, (&raw const basic).cast(), size_of_val(&basic))?;
        let mut cpu: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION = zeroed();
        cpu.ControlFlags = JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
        cpu.Anonymous.CpuRate = limits.cpu;
        set(JobObjectCpuRateControlInformation, (&raw const cpu).cast(), size_of_val(&cpu))?;
        let ui: JOBOBJECT_BASIC_UI_RESTRICTIONS = JOBOBJECT_BASIC_UI_RESTRICTIONS {
            UIRestrictionsClass: JOB_OBJECT_UILIMIT_HANDLES
                | JOB_OBJECT_UILIMIT_READCLIPBOARD
                | JOB_OBJECT_UILIMIT_WRITECLIPBOARD
                | JOB_OBJECT_UILIMIT_DESKTOP
                | JOB_OBJECT_UILIMIT_GLOBALATOMS
                | JOB_OBJECT_UILIMIT_EXITWINDOWS
                | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS,
        };
        set(JobObjectBasicUIRestrictions, (&raw const ui).cast(), size_of_val(&ui))?;
        Ok(job)
    }
}

/// A SID that belongs to nobody, new for each child.
pub fn fresh_sid() -> String {
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    format!("S-1-5-21-{}-{}-{}-1", (n >> 64) as u32 | 1, (n >> 32) as u32, n as u32)
}

pub fn environment(tmp: &str) -> Vec<u16> {
    // An AppContainer does not start without LOCALAPPDATA.
    let root = std::env::var("SystemRoot").unwrap_or(r"C:\Windows".into());
    let mut block: Vec<u16> = Vec::new();
    // Sorted, as Windows wants it.
    for (name, value) in [
        ("APPDATA", tmp.into()),
        ("ComSpec", format!(r"{root}\System32\cmd.exe")),
        ("LOCALAPPDATA", tmp.into()),
        ("PATH", format!(r"{root}\System32;{root}\System32\WindowsPowerShell\v1.0")),
        ("PATHEXT", ".COM;.EXE;.BAT;.CMD".into()),
        ("ProgramData", r"C:\ProgramData".into()),
        ("ProgramFiles", r"C:\Program Files".into()),
        ("PSModulePath", format!(r"{root}\System32\WindowsPowerShell\v1.0\Modules")),
        ("SystemDrive", "C:".into()),
        ("SystemRoot", root.clone()),
        ("TEMP", tmp.into()),
        ("TMP", tmp.into()),
        ("USERPROFILE", tmp.into()),
        ("windir", root.clone()),
    ] {
        block.extend(wide(format!("{name}={value}")));
    }
    block.push(0);
    block
}

/// The user's own process. `out` is the child's output; the child gets no other handle.
pub fn launch(variant: &str, tmp: &str, own: &str, input: HANDLE, out: HANDLE, limits: &Limits, child: &[String]) -> Result<Jail, String> {
    let fail = |what: &str| { let what = what.to_owned(); move |code: u32| format!("refused: {what} ({code})") };
    let job = job(limits).map_err(fail("job object"))?;
    unsafe {
        SetHandleInformation(out, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        SetHandleInformation(input, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    }
    if variant == "appc" {
        return app_container(tmp, own, input, out, job, child).map_err(fail("AppContainer"));
    }
    // The runner must fail to reach this. Otherwise the filters are missing.
    let canary = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("refused: canary ({e})"))?;
    let password = fs::read_to_string(format!(r"{DIR}\secret\jail-password"))
        .map_err(|e| format!("refused: password ({e})"))?;
    let me = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let mut args = vec![me, "inner".into(), variant.into(), tmp.into(), own.into(), canary.local_addr().unwrap().port().to_string(), "--".into()];
    args.extend_from_slice(child);
    let mut line = command_line(&args);
    unsafe {
        let mut info: PROCESS_INFORMATION = zeroed();
        let mut start: STARTUPINFOW = zeroed();
        start.cb = size_of::<STARTUPINFOW>() as u32;
        start.dwFlags = STARTF_USESTDHANDLES;
        start.hStdInput = input;
        start.hStdOutput = out;
        start.hStdError = out;
        let env = environment(tmp);
        ok(CreateProcessWithLogonW(
            wide(JAIL_USER).as_ptr(), wide(".").as_ptr(), wide(password.trim()).as_ptr(), 0,
            ptr::null(), line.as_mut_ptr(), CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            env.as_ptr().cast(), wide(DIR).as_ptr(), &start, &mut info,
        )).map_err(fail("sandbox user"))?;
        let jail = Jail { process: info.hProcess, job, pid: info.dwProcessId };
        if let Err(code) = ok(AssignProcessToJobObject(job, info.hProcess)) {
            TerminateProcess(info.hProcess, 70);
            return Err(fail("joining the job")(code));
        }
        ResumeThread(info.hThread);
        CloseHandle(info.hThread);
        // Until the runner has checked the filters. It then exits, or starts the child.
        std::mem::forget(canary);
        Ok(jail)
    }
}

fn app_container(tmp: &str, own: &str, input: HANDLE, out: HANDLE, job: HANDLE, child: &[String]) -> Res<Jail> {
    unsafe {
        let mut capabilities: SECURITY_CAPABILITIES = zeroed();
        capabilities.AppContainerSid = sid(own)?;
        start(ptr::null_mut(), tmp, input, out, child, Some(&mut capabilities), Some(job), None)
    }
}

/// Makes the AppContainer and returns its SID.
pub fn app_container_sid(name: &str) -> Res<String> {
    let mut p = ptr::null_mut();
    let n = wide(name);
    unsafe {
        let hr = CreateAppContainerProfile(n.as_ptr(), n.as_ptr(), n.as_ptr(), ptr::null(), 0, &mut p);
        if hr < 0 {
            let hr = DeriveAppContainerSidFromAppContainerName(n.as_ptr(), &mut p);
            if hr < 0 { return Err(hr as u32); }
        }
    }
    Ok(sid_text(p))
}

/// The last step of both ways. Only `input` (if any) and `out` are inherited.
unsafe fn start(
    token: HANDLE, tmp: &str, input: HANDLE, out: HANDLE, child: &[String],
    capabilities: Option<&mut SECURITY_CAPABILITIES>, job: Option<HANDLE>, process_sddl: Option<&str>,
) -> Res<Jail> {
    unsafe {
        let mut size = 0;
        InitializeProcThreadAttributeList(ptr::null_mut(), 3, 0, &mut size);
        let mut buf = vec![0u64; size / 8 + 1];
        let list = buf.as_mut_ptr().cast();
        ok(InitializeProcThreadAttributeList(list, 3, 0, &mut size))?;
        let set = |what: u32, value: *const c_void, size: usize| {
            ok(UpdateProcThreadAttribute(list, 0, what as usize, value, size, ptr::null_mut(), ptr::null()))
        };
        let handles = [out, input];
        let used = if input.is_null() { 1 } else { 2 };
        set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_ptr().cast(), used * size_of::<HANDLE>())?;
        if let Some(c) = &capabilities {
            set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, (&raw const **c).cast(), size_of::<SECURITY_CAPABILITIES>())?;
        }
        let jobs = [job.unwrap_or(ptr::null_mut())];
        if job.is_some() {
            set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_ptr().cast(), size_of_val(&jobs))?;
        }
        let mut start: STARTUPINFOEXW = zeroed();
        start.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        start.StartupInfo.hStdInput = input;
        start.StartupInfo.hStdOutput = out;
        start.StartupInfo.hStdError = out;
        start.lpAttributeList = list;
        let mut attributes: SECURITY_ATTRIBUTES = zeroed();
        attributes.nLength = size_of::<SECURITY_ATTRIBUTES>() as u32;
        if let Some(sddl) = process_sddl {
            attributes.lpSecurityDescriptor = descriptor(sddl)?.0;
        }
        let mut line = command_line(child);
        let env = environment(tmp);
        let mut info: PROCESS_INFORMATION = zeroed();
        let flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | DETACHED_PROCESS;
        ok(CreateProcessAsUserW(
            token, ptr::null(), line.as_mut_ptr(), &attributes, &attributes, 1, flags,
            env.as_ptr().cast(), wide(DIR).as_ptr(), (&raw const start).cast(), &mut info,
        ))?;
        CloseHandle(info.hThread);
        Ok(Jail { process: info.hProcess, job: job.unwrap_or(ptr::null_mut()), pid: info.dwProcessId })
    }
}

/// Runs as the sandbox user. Exits with 70 when it refuses.
pub fn inner(args: &[String]) -> i32 {
    match enter(args) {
        Ok(code) => code,
        Err(reason) => {
            println!("refused: {reason}");
            70
        }
    }
}
fn enter(args: &[String]) -> Result<i32, String> {
    let [variant, tmp, own, port] = &args[..4] else { return Err("arguments".into()) };
    let at = |what: &'static str| move |code: u32| format!("{what} ({code})");
    let canary = format!("127.0.0.1:{port}").parse().unwrap();
    match TcpStream::connect_timeout(&canary, Duration::from_secs(3)) {
        Err(e) if e.raw_os_error() == Some(10013) => {}
        Ok(_) => return Err("the network filters are missing".into()),
        Err(e) => return Err(format!("the network check says nothing ({e})")),
    }
    let logon = logon_sid().map_err(at("logon SID"))?;
    unsafe {
        let me = token(GetCurrentProcess(), TOKEN_ALL_ACCESS).map_err(at("token"))?;
        let mut child = me;
        let mut sddl = None;
        if variant != "user" {
            let strict = variant == "strict";
            let mut names = vec!["S-1-1-0", own.as_str()];
            if !strict {
                names.push(&logon);
            }
            if variant == "full" {
                names.push("S-1-5-32-545");
            }
            let mut sids = Vec::new();
            for name in names {
                sids.push(SID_AND_ATTRIBUTES { Sid: sid(name).map_err(at("SID"))?, Attributes: 0 });
            }
            let mut flags = DISABLE_MAX_PRIVILEGE;
            if variant != "full" {
                flags |= WRITE_RESTRICTED;
            }
            let disable = [SID_AND_ATTRIBUTES { Sid: sid(&logon).map_err(at("SID"))?, Attributes: 0 }];
            ok(CreateRestrictedToken(me, flags, strict as u32, disable.as_ptr(), 0, ptr::null(), sids.len() as u32, sids.as_ptr(), &mut child))
                .map_err(at("restricted token"))?;
            // What the child makes. In `strict` another child of this user can still read it, but not write to it.
            let user = my_sid().map_err(at("user SID"))?;
            let objects = if strict { format!("D:(A;;GA;;;SY)(A;;GA;;;{user})(A;;GA;;;{own})") } else { format!("D:(A;;GA;;;SY)(A;;GA;;;{logon})") };
            let default = TOKEN_DEFAULT_DACL { DefaultDacl: dacl(&objects).map_err(at("DACL"))? };
            ok(SetTokenInformation(child, TokenDefaultDacl, (&raw const default).cast(), size_of_val(&default) as u32))
                .map_err(at("default DACL"))?;
            if strict {
                // Neither the child nor this runner can be opened by another child.
                ok(SetKernelObjectSecurity(GetCurrentProcess(), DACL_SECURITY_INFORMATION, descriptor("D:(A;;GA;;;SY)").map_err(at("SD"))?.0))
                    .map_err(at("runner's DACL"))?;
                sddl = Some("D:(A;;GA;;;SY)".into());
            } else {
                sddl = Some(objects);
            }
            if IsTokenRestricted(child) == 0 && variant == "full" {
                return Err("the token is not restricted".into());
            }
        }
        let _ = SE_GROUP_LOGON_ID;
        let out = GetStdHandle(STD_OUTPUT_HANDLE);
        SetHandleInformation(out, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        let input = GetStdHandle(STD_INPUT_HANDLE);
        SetHandleInformation(input, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        let jail = start(child, tmp, input, out, &args_after(args), None, None, sddl.as_deref()).map_err(at("starting the child"))?;
        println!("started {}", jail.pid);
        let code = jail.wait(INFINITE).unwrap_or(1);
        std::mem::forget(jail);
        Ok(code as i32)
    }
}

/// A pipe whose write end goes to the child.
pub fn pipe() -> io::Result<(fs::File, HANDLE)> {
    use std::os::windows::io::FromRawHandle;
    let (mut r, mut w) = (ptr::null_mut(), ptr::null_mut());
    unsafe {
        ok(windows_sys::Win32::System::Pipes::CreatePipe(&mut r, &mut w, ptr::null(), 0))
            .map_err(|c| io::Error::from_raw_os_error(c as i32))?;
        Ok((fs::File::from_raw_handle(r), w))
    }
}
