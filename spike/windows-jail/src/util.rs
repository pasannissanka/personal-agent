use std::{ffi::OsStr, os::windows::ffi::OsStrExt, ptr};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    System::Threading::*,
};

pub type Res<T = ()> = Result<T, u32>;

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain([0]).collect()
}
pub fn last() -> u32 {
    unsafe { GetLastError() }
}
/// For the many calls that return FALSE on failure.
pub fn ok(result: i32) -> Res {
    if result != 0 { Ok(()) } else { Err(last()) }
}

pub fn token(process: HANDLE, access: u32) -> Res<HANDLE> {
    let mut h = ptr::null_mut();
    unsafe { ok(OpenProcessToken(process, access, &mut h))? };
    Ok(h)
}
/// u64 so that the structures in it are aligned.
pub fn token_info(token: HANDLE, class: TOKEN_INFORMATION_CLASS) -> Res<Vec<u64>> {
    let mut len = 0;
    unsafe {
        GetTokenInformation(token, class, ptr::null_mut(), 0, &mut len);
        let mut buf = vec![0u64; len as usize / 8 + 1];
        ok(GetTokenInformation(token, class, buf.as_mut_ptr().cast(), len, &mut len))?;
        Ok(buf)
    }
}
pub fn sid_text(sid: PSID) -> String {
    let mut p = ptr::null_mut();
    unsafe {
        ConvertSidToStringSidW(sid, &mut p);
        let len = (0..).take_while(|&i| *p.add(i) != 0).count();
        String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
    }
}
/// Leaked on purpose: a trial process is short-lived.
pub fn sid(text: &str) -> Res<PSID> {
    let mut p = ptr::null_mut();
    unsafe { ok(ConvertStringSidToSidW(wide(text).as_ptr(), &mut p))? };
    Ok(p)
}
pub fn my_sid() -> Res<String> {
    let info = token_info(token(unsafe { GetCurrentProcess() }, TOKEN_QUERY)?, TokenUser)?;
    Ok(sid_text(unsafe { (*info.as_ptr().cast::<TOKEN_USER>()).User.Sid }))
}
pub fn logon_sid() -> Res<String> {
    let info = token_info(token(unsafe { GetCurrentProcess() }, TOKEN_QUERY)?, TokenLogonSid)?;
    Ok(sid_text(unsafe { (*info.as_ptr().cast::<TOKEN_GROUPS>()).Groups[0].Sid }))
}
pub fn account_sid(name: &str) -> Res<String> {
    let (mut buf, mut len) = ([0u64; 16], 128u32);
    let (mut domain, mut dlen, mut kind) = ([0u16; 256], 256u32, 0);
    unsafe {
        ok(LookupAccountNameW(
            ptr::null(),
            wide(name).as_ptr(),
            buf.as_mut_ptr().cast(),
            &mut len,
            domain.as_mut_ptr(),
            &mut dlen,
            &mut kind,
        ))?;
    }
    Ok(sid_text(buf.as_mut_ptr().cast()))
}
/// A self-relative security descriptor and its size.
pub fn descriptor(sddl: &str) -> Res<(PSECURITY_DESCRIPTOR, u32)> {
    let (mut sd, mut len) = (ptr::null_mut(), 0);
    unsafe {
        ok(ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(sddl).as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            &mut len,
        ))?;
    }
    Ok((sd, len))
}
pub fn dacl(sddl: &str) -> Res<*mut ACL> {
    let (sd, _) = descriptor(sddl)?;
    let (mut present, mut acl, mut default) = (0, ptr::null_mut(), 0);
    unsafe { ok(GetSecurityDescriptorDacl(sd, &mut present, &mut acl, &mut default))? };
    Ok(acl)
}
/// Quotes as CommandLineToArgvW reads it. No argument here ends in a backslash or holds a quote after one.
pub fn command_line(args: &[String]) -> Vec<u16> {
    let quoted: Vec<_> = args.iter().map(|a| format!("\"{}\"", a.replace('"', "\\\""))).collect();
    wide(quoted.join(" "))
}
pub fn args_after(args: &[String]) -> Vec<String> {
    args.iter().skip_while(|a| *a != "--").skip(1).cloned().collect()
}
