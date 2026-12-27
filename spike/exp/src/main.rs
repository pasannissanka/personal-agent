#![cfg(windows)]
use std::{ffi::{c_void, OsStr}, mem::zeroed, os::windows::ffi::OsStrExt, ptr};
use windows_sys::Win32::{Foundation::*, Security::{Isolation::*, *}, Storage::FileSystem::*, System::{JobObjects::*, Pipes::*, Threading::*}};
unsafe extern "C" { fn _get_osfhandle(fd: i32) -> isize; }
fn wide(s: impl AsRef<OsStr>) -> Vec<u16> { s.as_ref().encode_wide().chain([0]).collect() }
fn main() { unsafe {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (profile, ui) = (args[0] == "profile", args[1] == "ui");
    let mut infos = String::new();
    let mut h: Vec<HANDLE> = vec![];
    for fd in 0..6 {
        let x = std::panic::catch_unwind(|| _get_osfhandle(fd)).unwrap_or(-3);
        let hx = x as HANDLE;
        let mut f = 0; 
        let pipe = GetNamedPipeInfo(hx, &mut f, ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
        infos += &format!("fd{fd}={x} type={} pipe={pipe} flags={f}; ", GetFileType(hx));
        h.push(hx);
        if fd == 4 { break }
    }
    eprintln!("[exp] {infos}");
    let mut inj = 0; IsProcessInJob(GetCurrentProcess(), ptr::null_mut(), &mut inj);
    let name = wide(format!("hn-exp-{}", std::process::id()));
    let mut sid: PSID = ptr::null_mut();
    let hr = if profile { CreateAppContainerProfile(name.as_ptr(), name.as_ptr(), name.as_ptr(), ptr::null(), 0, &mut sid) } else { DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid) };
    eprintln!("[exp] in job={inj} sid hr={hr:x}");
    let job = CreateJobObjectW(ptr::null(), ptr::null());
    let mut b: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
    b.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY;
    b.JobMemoryLimit = 1 << 30;
    let r = SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const b).cast(), size_of_val(&b) as u32);
    let mut r2 = 9;
    if ui { let u = JOBOBJECT_BASIC_UI_RESTRICTIONS { UIRestrictionsClass: 0xff }; r2 = SetInformationJobObject(job, JobObjectBasicUIRestrictions, (&raw const u).cast(), size_of_val(&u) as u32); }
    let mut size = 0;
    InitializeProcThreadAttributeList(ptr::null_mut(), 3, 0, &mut size);
    let mut buf = vec![0u64; size / 8 + 1];
    let list: LPPROC_THREAD_ATTRIBUTE_LIST = buf.as_mut_ptr().cast();
    InitializeProcThreadAttributeList(list, 3, 0, &mut size);
    let given = [h[0], h[1], h[2], h[4]];
    for x in given { let r = SetHandleInformation(x, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT); if r == 0 { eprintln!("[exp] inherit {}", GetLastError()); } }
    let caps = SECURITY_CAPABILITIES { AppContainerSid: sid, Capabilities: ptr::null_mut(), CapabilityCount: 0, Reserved: 0 };
    let jobs = [job];
    let set = |w: u32, v: *const c_void, s: usize| { let r = UpdateProcThreadAttribute(list, 0, w as usize, v, s, ptr::null_mut(), ptr::null()); if r == 0 { eprintln!("[exp] attr {}", GetLastError()) } };
    set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, given.as_ptr().cast(), size_of_val(&given));
    set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, (&raw const caps).cast(), size_of_val(&caps));
    set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_ptr().cast(), 8);
    let mut fds: Vec<u8> = 5i32.to_ne_bytes().to_vec();
    fds.extend([9u8, 9, 9, 0, 9]);
    for x in [h[0], h[1], h[2], INVALID_HANDLE_VALUE, h[4]] { fds.extend((x as usize).to_ne_bytes()); }
    let mut s: STARTUPINFOEXW = zeroed();
    s.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    s.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    s.StartupInfo.hStdInput = h[0]; s.StartupInfo.hStdOutput = h[1]; s.StartupInfo.hStdError = h[2];
    s.StartupInfo.cbReserved2 = fds.len() as u16; s.StartupInfo.lpReserved2 = fds.as_mut_ptr();
    s.lpAttributeList = list;
    let mut env: Vec<u16> = vec![];
    for v in ["LANG=C", "LOCALAPPDATA=C:\\nowhere", "SystemRoot=C:\\Windows"] { env.extend(wide(v)); }
    env.push(0);
    let mut line = wide(format!("\"{}\" {}", args[2], args[3..].join(" ")));
    let mut p: PROCESS_INFORMATION = zeroed();
    let r3 = CreateProcessW(wide(&args[2]).as_ptr(), line.as_mut_ptr(), ptr::null(), ptr::null(), 1, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | DETACHED_PROCESS, env.as_ptr().cast(), wide("C:\\Windows\\System32").as_ptr(), (&raw const s).cast(), &mut p);
    eprintln!("[exp] limit={r} ui={r2} create={r3} error={}", if r3 == 0 { GetLastError() } else { 0 });
    if r3 != 0 { let w = WaitForSingleObject(p.hProcess, 15000); let mut c = 0; GetExitCodeProcess(p.hProcess, &mut c); eprintln!("[exp] wait={w} exit={c:x}"); }
    if profile { DeleteAppContainerProfile(name.as_ptr()); }
}}
