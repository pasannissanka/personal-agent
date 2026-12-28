//! OS bindings: the only module of this crate with `unsafe` (C-25).
#![allow(unsafe_code)]

#[cfg(target_os = "linux")]
pub use linux::*;
#[cfg(target_os = "windows")]
pub use windows::*;

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::BTreeSet;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::sync::{Mutex, PoisonError};

    static TAKEN: Mutex<BTreeSet<RawFd>> = Mutex::new(BTreeSet::new());

    /// Takes ownership of a descriptor this process inherited. `None` for stdio, for a number that is not open, and
    /// for one that was taken before. Call it before the process opens anything that could take the number.
    pub fn take_inherited(fd: RawFd) -> Option<OwnedFd> {
        let mut taken = TAKEN.lock().unwrap_or_else(PoisonError::into_inner);
        // SAFETY: F_GETFD only reads the descriptor's flags, and fails on a number that is not open.
        if fd < 3 || unsafe { libc::fcntl(fd, libc::F_GETFD) } < 0 || !taken.insert(fd) {
            return None;
        }
        // SAFETY: the number is open, is not stdio and was never handed out here. Both entry points call this
        // before they open a file, so no other owner exists.
        Some(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    /// Chooses whether a descriptor stays open in the program this process executes next.
    pub fn set_inherited(fd: &OwnedFd, inherited: bool) -> io::Result<()> {
        let flags = if inherited { 0 } else { libc::FD_CLOEXEC };
        // SAFETY: the descriptor is open for as long as it is borrowed, and F_SETFD touches no memory.
        check(unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, flags) }.into())
    }

    /// Marks every descriptor except stdio as closed for the next program, so a handle that hostd leaked, such as
    /// its database, cannot reach the child.
    pub fn seal_descriptors() -> io::Result<()> {
        let flags = libc::CLOSE_RANGE_CLOEXEC;
        // SAFETY: with CLOSE_RANGE_CLOEXEC the call closes nothing now and touches no memory.
        check(unsafe { libc::syscall(libc::SYS_close_range, 3, u32::MAX, flags) })
    }

    /// Whether a descriptor is a file of a cgroup v2 file system.
    pub fn is_cgroup2(fd: &OwnedFd) -> bool {
        let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
        // SAFETY: the descriptor is open for as long as it is borrowed, and the buffer has the size of the type.
        if unsafe { libc::fstatfs(fd.as_raw_fd(), info.as_mut_ptr()) } != 0 {
            return false;
        }
        // SAFETY: fstatfs succeeded, so it filled the buffer.
        unsafe { info.assume_init() }.f_type == libc::CGROUP2_SUPER_MAGIC
    }

    /// Has the kernel kill this process as soon as its parent is dead. It says nothing about a parent that is dead
    /// already: the caller finds that out by writing to it.
    pub fn die_with_parent() -> io::Result<()> {
        // SAFETY: PR_SET_PDEATHSIG takes a signal number and touches no memory.
        check(unsafe { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) }.into())
    }

    /// The kernel's Landlock ABI version. It is an error when Landlock is not built in or not turned on.
    pub fn landlock_abi() -> io::Result<i64> {
        const VERSION: libc::c_uint = 1; // LANDLOCK_CREATE_RULESET_VERSION
        let none = std::ptr::null::<libc::c_void>();
        let size: libc::size_t = 0;
        // SAFETY: with the VERSION flag the kernel requires a null pointer and size 0, and reads no memory.
        let abi = unsafe { libc::syscall(libc::SYS_landlock_create_ruleset, none, size, VERSION) };
        check(abi).map(|()| abi)
    }

    fn check(result: libc::c_long) -> io::Result<()> {
        if result < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use std::ffi::{OsStr, OsString, c_void};
    use std::io;
    use std::mem::{size_of, size_of_val, zeroed};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::path::{Path, PathBuf};
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation};
    use windows_sys::Win32::Foundation::*;
    use windows_sys::Win32::Security::Authorization::*;
    use windows_sys::Win32::Security::Isolation::*;
    use windows_sys::Win32::Security::*;
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_TYPE_CHAR,
        GetFileType, SYNCHRONIZE,
    };
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::System::Console::GetConsoleMode;
    use windows_sys::Win32::System::JobObjects::*;
    use windows_sys::Win32::System::Pipes::GetNamedPipeInfo;
    use windows_sys::Win32::System::Registry::*;
    use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
    use windows_sys::Win32::System::Threading::*;

    /// Text for the system, which ends at the first zero.
    fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
        text.as_ref().encode_wide().chain([0]).collect()
    }

    fn check(result: i32) -> io::Result<()> {
        match result {
            0 => Err(io::Error::last_os_error()),
            _ => Ok(()),
        }
    }

    /// For the calls that return an error code.
    fn code(result: u32) -> io::Result<()> {
        match result {
            0 => Ok(()),
            code => Err(io::Error::from_raw_os_error(code as i32)),
        }
    }

    /// For the calls that return an HRESULT.
    fn hresult(result: i32) -> io::Result<()> {
        match result {
            0.. => Ok(()),
            _ => Err(io::Error::from_raw_os_error(result)),
        }
    }

    /// The text at `p`, which a system call has just written.
    ///
    /// # Safety
    /// `p` points to UTF-16 text that ends with a zero.
    unsafe fn text(p: *const u16) -> OsString {
        // SAFETY: the caller promises a zero at the end, and nothing is read behind it.
        let text = unsafe {
            let length = (0..).take_while(|&i| *p.add(i) != 0).count();
            std::slice::from_raw_parts(p, length)
        };
        OsString::from_wide(text)
    }

    static TAKEN: AtomicBool = AtomicBool::new(false);

    /// Takes ownership of the pipes that this process inherited besides its stdio, by number. `None` for anything else,
    /// and for a pipe that is in the table twice: it can have only one owner. Later calls return nothing.
    pub fn take_pipes() -> Vec<Option<OwnedHandle>> {
        if TAKEN.swap(true, Ordering::Relaxed) {
            return Vec::new();
        }
        let table = inherited_descriptors();
        let once = |handle| table.iter().filter(|&&other| other == handle).count() == 1;
        let own = |(n, &handle): (usize, &RawHandle)| {
            // SAFETY: the handle is an open pipe that the parent made for this process. It is not stdio, is in the table
            // once, and the table is read only once, so it has no other owner.
            (n > 2 && is_pipe(handle) && once(handle))
                .then(|| unsafe { OwnedHandle::from_raw_handle(handle) })
        };
        table.iter().enumerate().map(own).collect()
    }

    /// The table of descriptors that the C runtimes and libuv hand to a new process: a count, a byte of flags for
    /// each descriptor and then a handle for each.
    fn inherited_descriptors() -> Vec<RawHandle> {
        // SAFETY: an all-zero STARTUPINFOW is valid, and the call only fills it.
        let info = unsafe {
            let mut info: STARTUPINFOW = zeroed();
            GetStartupInfoW(&mut info);
            info
        };
        if info.lpReserved2.is_null() {
            return Vec::new();
        }
        // SAFETY: the system copied `cbReserved2` bytes to this address when it made the process, and keeps them.
        let table = unsafe {
            std::slice::from_raw_parts(info.lpReserved2.cast_const(), info.cbReserved2.into())
        };
        const HANDLE_SIZE: usize = size_of::<RawHandle>();
        let Some((count, rest)) = table.split_first_chunk() else {
            return Vec::new();
        };
        let handles = rest.get(u32::from_ne_bytes(*count) as usize..);
        let handles = handles.unwrap_or_default().as_chunks::<HANDLE_SIZE>().0;
        let handles = handles
            .iter()
            .map(|h| usize::from_ne_bytes(*h) as RawHandle);
        handles.take(u32::from_ne_bytes(*count) as usize).collect()
    }

    /// The same table for the child, with a hole for each `None`.
    fn descriptor_table(descriptors: &[Option<RawHandle>]) -> Vec<u8> {
        const OPEN_PIPE: u8 = 0x01 | 0x08;
        let mut table = (descriptors.len() as u32).to_ne_bytes().to_vec();
        table.extend(descriptors.iter().map(|d| d.map_or(0, |_| OPEN_PIPE)));
        for descriptor in descriptors {
            let handle = descriptor.unwrap_or(INVALID_HANDLE_VALUE);
            table.extend((handle as usize).to_ne_bytes());
        }
        table
    }

    /// A pipe. False for a socket, which the system calls a pipe in other places.
    pub fn is_pipe(handle: RawHandle) -> bool {
        let none = ptr::null_mut();
        // SAFETY: the call checks the handle and takes null for what the caller does not ask for.
        unsafe { GetNamedPipeInfo(handle, none, none, none, none) != 0 }
    }

    /// A device that is no console, such as the null device.
    pub fn is_null_device(handle: RawHandle) -> bool {
        let mut mode = 0;
        // SAFETY: both calls check the handle, and only write to `mode`.
        unsafe { GetFileType(handle) == FILE_TYPE_CHAR && GetConsoleMode(handle, &mut mode) == 0 }
    }

    pub fn windows_directory() -> io::Result<PathBuf> {
        let mut buffer = [0; 260];
        // SAFETY: the call writes at most as many characters as the buffer has.
        let length = unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), 260) } as usize;
        check(length as i32)?;
        let path = buffer.get(..length).ok_or(io::ErrorKind::InvalidData)?;
        Ok(OsString::from_wide(path).into())
    }

    /// The identity of one AppContainer.
    pub struct Sid(PSID);

    impl Drop for Sid {
        fn drop(&mut self) {
            // SAFETY: `make_container` got this SID from the system, which asks for FreeSid.
            unsafe { FreeSid(self.0) };
        }
    }

    /// Makes an AppContainer without capabilities. It fails when the name is taken.
    pub fn make_container(name: &str) -> io::Result<Sid> {
        let (name, mut sid) = (wide(name), ptr::null_mut());
        let text = name.as_ptr();
        // SAFETY: the texts end with a zero and outlive the call, and there is no list of capabilities.
        hresult(unsafe { CreateAppContainerProfile(text, text, text, ptr::null(), 0, &mut sid) })?;
        Ok(Sid(sid))
    }

    fn sid_text(sid: &Sid) -> io::Result<OsString> {
        let mut found = ptr::null_mut();
        // SAFETY: the SID is valid. The text that comes back is read once and then freed as documented.
        unsafe {
            check(ConvertSidToStringSidW(sid.0, &mut found))?;
            let copy = text(found);
            LocalFree(found.cast());
            Ok(copy)
        }
    }

    /// Where Windows lets the AppContainer store data of its own.
    pub fn container_folder(sid: &Sid) -> io::Result<PathBuf> {
        let (name, mut path) = (wide(sid_text(sid)?), ptr::null_mut());
        // SAFETY: the name outlives the call. The path that comes back is read once and then freed as documented.
        unsafe {
            hresult(GetAppContainerFolderPath(name.as_ptr(), &mut path))?;
            let folder = PathBuf::from(text(path));
            CoTaskMemFree(path.cast());
            Ok(folder)
        }
    }

    /// Our own value in the key that Windows keeps for an AppContainer, and deletes with it.
    const NOTE: &str = "HnJailPaths";

    /// Keeps a text with an AppContainer. Its child cannot change it.
    pub fn note(sid: &Sid, note: &OsStr) -> io::Result<()> {
        let mut key = OsString::from(CONTAINERS);
        key.push(r"\");
        key.push(sid_text(sid)?);
        let (key, name, note) = (wide(key), wide(NOTE), wide(note));
        let (value, size) = (note.as_ptr().cast(), size_of_val(note.as_slice()) as u32);
        let mut open = ptr::null_mut();
        // SAFETY: all texts outlive the calls, `value` is readable for `size` bytes, and the key is closed once.
        unsafe {
            code(RegOpenKeyExW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut open,
            ))?;
            let set = code(RegSetValueExW(open, name.as_ptr(), 0, REG_SZ, value, size));
            RegCloseKey(open);
            set
        }
    }

    pub fn delete_container(name: &str) -> io::Result<()> {
        // SAFETY: the text ends with a zero and outlives the call.
        hresult(unsafe { DeleteAppContainerProfile(wide(name).as_ptr()) })
    }

    /// The SID that belongs to a name, whether the AppContainer is there or not.
    pub fn sid_of(name: &str) -> io::Result<Sid> {
        let mut sid = ptr::null_mut();
        // SAFETY: the text ends with a zero and outlives the call.
        hresult(unsafe {
            DeriveAppContainerSidFromAppContainerName(wide(name).as_ptr(), &mut sid)
        })?;
        Ok(Sid(sid))
    }

    /// Where Windows lists the AppContainers of this user.
    const CONTAINERS: &str = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings";

    /// Name and note of every AppContainer of this user. The note is empty for one without.
    pub fn containers() -> io::Result<Vec<(String, io::Result<OsString>)>> {
        let mut key = ptr::null_mut();
        // SAFETY: the text outlives the call, which only writes to `key`.
        match unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                wide(CONTAINERS).as_ptr(),
                0,
                KEY_READ,
                &mut key,
            )
        } {
            // This user never had one.
            ERROR_FILE_NOT_FOUND => return Ok(Vec::new()),
            result => code(result)?,
        }
        let mut found = Vec::new();
        for index in 0.. {
            let mut name = [0; 256];
            let (mut length, none) = (name.len() as u32, ptr::null_mut());
            // SAFETY: the key is open, and the call writes at most `length` characters.
            let result = unsafe {
                RegEnumKeyExW(
                    key,
                    index,
                    name.as_mut_ptr(),
                    &mut length,
                    none,
                    ptr::null_mut(),
                    none,
                    ptr::null_mut(),
                )
            };
            if result != 0 {
                // SAFETY: the key is open and not used after this.
                unsafe { RegCloseKey(key) };
                if result != ERROR_NO_MORE_ITEMS {
                    code(result)?;
                }
                break;
            }
            // One that is being deleted at this moment can lack its name.
            if let Ok(moniker) = value(key, &name, "Moniker")
                && let Ok(moniker) = moniker.into_string()
            {
                let note = match value(key, &name, NOTE) {
                    Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(OsString::new()),
                    note => note,
                };
                found.push((moniker, note));
            }
        }
        Ok(found)
    }

    /// A text of the registry. `subkey` ends with a zero.
    fn value(key: HKEY, subkey: &[u16], name: &str) -> io::Result<OsString> {
        let mut buffer = vec![0u16; 32 << 10];
        let mut size = size_of_val(buffer.as_slice()) as u32;
        // SAFETY: the key is open, both texts end with a zero, and the call writes at most `size` bytes. It fails for a
        // value that is no text, and ends the text with a zero.
        unsafe {
            let (to, none) = (buffer.as_mut_ptr().cast(), ptr::null_mut());
            let name = wide(name);
            code(RegGetValueW(
                key,
                subkey.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                none,
                to,
                &mut size,
            ))?;
            Ok(text(buffer.as_ptr()))
        }
    }

    /// A name that is taken for as long as this process lives, however it ends.
    pub struct Alive(#[expect(dead_code, reason = "held open")] OwnedHandle);

    impl Alive {
        pub fn new(name: &str) -> io::Result<Self> {
            // SAFETY: the text outlives the call, whose result is checked before it is owned.
            unsafe {
                let handle =
                    CreateEventW(ptr::null(), 1, 0, wide(format!(r"Global\{name}")).as_ptr());
                check(i32::from(!handle.is_null()))?;
                Ok(Self(OwnedHandle::from_raw_handle(handle)))
            }
        }

        /// Only a name that is surely gone is not alive: one that may not be opened is.
        pub fn is(name: &str) -> bool {
            // SAFETY: the text outlives the call. A handle that comes back is closed at once and nobody else has it.
            unsafe {
                let name = wide(format!(r"Global\{name}"));
                let handle = OpenEventW(SYNCHRONIZE, 0, name.as_ptr());
                if handle.is_null() {
                    return GetLastError() != ERROR_FILE_NOT_FOUND;
                }
                CloseHandle(handle);
                true
            }
        }
    }

    /// The process that started this one.
    pub struct Parent(OwnedHandle);

    impl Parent {
        /// Fails if it has ended already.
        pub fn open() -> io::Result<Self> {
            // SAFETY: the structure is plain data that the call fills, with its size given. The handle is checked before
            // it is owned.
            let parent = unsafe {
                let mut info: PROCESS_BASIC_INFORMATION = zeroed();
                let (to, size) = ((&raw mut info).cast(), size_of_val(&info) as u32);
                let me = GetCurrentProcess();
                let status = NtQueryInformationProcess(
                    me,
                    ProcessBasicInformation,
                    to,
                    size,
                    ptr::null_mut(),
                );
                if status < 0 {
                    return Err(io::Error::other(format!("no parent: {status:x}")));
                }
                let id = info.InheritedFromUniqueProcessId as u32;
                let access = PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION;
                let handle = OpenProcess(access, 0, id);
                check(i32::from(!handle.is_null()))?;
                OwnedHandle::from_raw_handle(handle)
            };
            // SAFETY: this pseudo-handle is always valid.
            let me = unsafe { GetCurrentProcess() };
            // The number can belong to a new process by now. A parent is older than its child.
            if created(parent.as_raw_handle())? > created(me)? {
                return Err(io::Error::other("the parent has ended"));
            }
            Ok(Self(parent))
        }
    }

    /// When a process was made, in the system's unit.
    fn created(process: RawHandle) -> io::Result<u64> {
        // SAFETY: the handle is open, and the call only writes to the four values.
        let time = unsafe {
            let [mut made, mut ended, mut kernel, mut user]: [FILETIME; 4] = zeroed();
            check(GetProcessTimes(
                process,
                &mut made,
                &mut ended,
                &mut kernel,
                &mut user,
            ))?;
            made
        };
        Ok(u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime))
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Access {
        /// Read a program and run it.
        Run,
        /// Read, but not run or load as a library.
        Read,
        /// Everything but running it and changing its access list or owner.
        Write,
        /// Takes away all entries of the SID.
        None,
    }

    /// Changes what the SID may do with a file, or with a directory and all below it. Other entries stay.
    /// Two changes at once would lose one of them: the caller holds `Lock`.
    pub fn set_access(path: &Path, sid: &Sid, access: Access) -> io::Result<()> {
        let read = FILE_GENERIC_READ;
        let (mode, rights) = match access {
            Access::Run => (GRANT_ACCESS, read | FILE_GENERIC_EXECUTE),
            Access::Read => (GRANT_ACCESS, read),
            Access::Write => (GRANT_ACCESS, read | FILE_GENERIC_WRITE | DELETE),
            Access::None => (REVOKE_ACCESS, 0),
        };
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: rights,
            grfAccessMode: mode,
            grfInheritance: match path.is_dir() {
                true => SUB_CONTAINERS_AND_OBJECTS_INHERIT,
                false => NO_INHERITANCE,
            },
            Trustee: TRUSTEE_W {
                pMultipleTrustee: ptr::null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid.0.cast(),
            },
        };
        let (path, what) = (wide(path), DACL_SECURITY_INFORMATION);
        let (owner, group, sacl) = (ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
        let (mut old, mut new, mut descriptor) =
            (ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
        // SAFETY: every pointer is null or to a value that outlives the call. `old` points into `descriptor`, and
        // both `descriptor` and `new` are freed only after their last use.
        unsafe {
            let file = path.as_ptr();
            code(GetNamedSecurityInfoW(
                file,
                SE_FILE_OBJECT,
                what,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut old,
                ptr::null_mut(),
                &mut descriptor,
            ))?;
            // A null list lets everybody in: an entry for the child would shut out all others.
            let made = match old.is_null() {
                true => Err(io::Error::other("the file has no access list")),
                false => code(SetEntriesInAclW(1, &entry, old, &mut new)),
            };
            let set = made.and_then(|()| {
                code(SetNamedSecurityInfoW(
                    file,
                    SE_FILE_OBJECT,
                    what,
                    owner,
                    group,
                    new,
                    sacl,
                ))
            });
            LocalFree(new.cast());
            LocalFree(descriptor);
            set
        }
    }

    /// One process at a time, of all that ask for the same name.
    pub struct Lock(OwnedHandle);

    impl Lock {
        pub fn take(name: &str, patience_ms: u32) -> io::Result<Self> {
            // SAFETY: the text outlives the call, whose result is checked before it is owned.
            let lock = unsafe {
                let handle = CreateMutexW(ptr::null(), 0, wide(name).as_ptr());
                check(i32::from(!handle.is_null()))?;
                OwnedHandle::from_raw_handle(handle)
            };
            // SAFETY: the handle is open.
            match unsafe { WaitForSingleObject(lock.as_raw_handle(), patience_ms) } {
                // Abandoned: its last owner was killed. Each change of an access list is whole or not made.
                WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(lock)),
                WAIT_TIMEOUT => Err(io::ErrorKind::TimedOut.into()),
                _ => Err(io::Error::last_os_error()),
            }
        }
    }

    impl Drop for Lock {
        fn drop(&mut self) {
            // SAFETY: the handle is open, and the thread that took the lock drops it: a `Lock` is not sent.
            unsafe { ReleaseMutex(self.0.as_raw_handle()) };
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Limits {
        /// Bytes, for all processes together.
        pub memory: usize,
        pub processes: u32,
        /// Of all processors together, in hundredths of a percent.
        pub cpu_rate: u32,
    }

    /// Everything in it dies when the last handle is closed, so with this process at the latest.
    pub struct Job(OwnedHandle);

    const JOB_FLAGS: u32 = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_JOB_MEMORY
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    const CPU_FLAGS: u32 =
        JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
    /// No handles of other programs' windows, no clipboard, no other desktop, no shutdown.
    const UI_FLAGS: u32 = JOB_OBJECT_UILIMIT_HANDLES
        | JOB_OBJECT_UILIMIT_READCLIPBOARD
        | JOB_OBJECT_UILIMIT_WRITECLIPBOARD
        | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS
        | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
        | JOB_OBJECT_UILIMIT_GLOBALATOMS
        | JOB_OBJECT_UILIMIT_DESKTOP
        | JOB_OBJECT_UILIMIT_EXITWINDOWS;

    impl Job {
        pub fn new(limits: Limits) -> io::Result<Self> {
            // SAFETY: a job without a name and with the default access list. The result is checked before it is owned.
            let job = unsafe {
                let handle = CreateJobObjectW(ptr::null(), ptr::null());
                check(i32::from(!handle.is_null()))?;
                Self(OwnedHandle::from_raw_handle(handle))
            };
            // SAFETY: plain C structures, for which all-zero is a valid value.
            let (mut basic, mut cpu) = unsafe {
                let basic: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
                let cpu: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION = zeroed();
                (basic, cpu)
            };
            basic.BasicLimitInformation.LimitFlags = JOB_FLAGS;
            basic.BasicLimitInformation.ActiveProcessLimit = limits.processes;
            basic.JobMemoryLimit = limits.memory;
            cpu.ControlFlags = CPU_FLAGS;
            cpu.Anonymous.CpuRate = limits.cpu_rate;
            let ui = JOBOBJECT_BASIC_UI_RESTRICTIONS {
                UIRestrictionsClass: UI_FLAGS,
            };
            job.set(JobObjectExtendedLimitInformation, &basic)?;
            job.set(JobObjectCpuRateControlInformation, &cpu)?;
            job.set(JobObjectBasicUIRestrictions, &ui)?;
            Ok(job)
        }

        /// `T` must be the structure of `class`; the system checks its size.
        fn set<T>(&self, class: JOBOBJECTINFOCLASS, value: &T) -> io::Result<()> {
            let (value, size) = (ptr::from_ref(value).cast(), size_of::<T>() as u32);
            // SAFETY: the job is open, and `value` is readable for `size` bytes.
            check(unsafe { SetInformationJobObject(self.0.as_raw_handle(), class, value, size) })
        }

        fn get<T>(&self, class: JOBOBJECTINFOCLASS) -> io::Result<T> {
            let none = ptr::null_mut();
            // SAFETY: only used below with plain C structures, for which all-zero is valid. The system writes at most
            // `size_of::<T>()` bytes.
            unsafe {
                let mut value: T = zeroed();
                let (to, size) = ((&raw mut value).cast(), size_of::<T>() as u32);
                check(QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    class,
                    to,
                    size,
                    none,
                ))?;
                Ok(value)
            }
        }

        /// What the system says that it enforces.
        fn limits(&self) -> io::Result<Option<Limits>> {
            let basic: JOBOBJECT_EXTENDED_LIMIT_INFORMATION =
                self.get(JobObjectExtendedLimitInformation)?;
            let cpu: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION =
                self.get(JobObjectCpuRateControlInformation)?;
            let ui: JOBOBJECT_BASIC_UI_RESTRICTIONS = self.get(JobObjectBasicUIRestrictions)?;
            let whole = basic.BasicLimitInformation.LimitFlags == JOB_FLAGS
                && cpu.ControlFlags == CPU_FLAGS
                && ui.UIRestrictionsClass == UI_FLAGS;
            Ok(whole.then_some(Limits {
                memory: basic.JobMemoryLimit,
                processes: basic.BasicLimitInformation.ActiveProcessLimit,
                // SAFETY: every variant of the union is four bytes of plain data.
                cpu_rate: unsafe { cpu.Anonymous.CpuRate },
            }))
        }

        /// Kills all that runs in it. Its end comes soon after, not at once.
        pub fn kill(&self) -> io::Result<()> {
            // SAFETY: the job is open.
            check(unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) })
        }

        pub fn is_empty(&self) -> io::Result<bool> {
            let count: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION =
                self.get(JobObjectBasicAccountingInformation)?;
            Ok(count.ActiveProcesses == 0)
        }
    }

    pub struct Start<'a> {
        pub exe: &'a Path,
        /// Quoted, with the program's own name first.
        pub command_line: &'a OsStr,
        /// Sorted by name.
        pub environment: &'a [(String, OsString)],
        pub directory: &'a Path,
        /// By number. The first three are stdio. The child inherits these handles and no other.
        pub descriptors: &'a [Option<RawHandle>],
    }

    /// A process that has not run yet, until `resume`.
    pub struct Process {
        process: OwnedHandle,
        thread: OwnedHandle,
    }

    impl Process {
        /// Starts the program in the job and in the AppContainer from its first moment on.
        pub fn start(start: &Start, sid: &Sid, job: &Job) -> io::Result<Self> {
            let mut handles: Vec<RawHandle> = start.descriptors.iter().flatten().copied().collect();
            handles.sort_unstable();
            handles.dedup();
            for &handle in &handles {
                // SAFETY: the call checks the handle.
                check(unsafe {
                    SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)
                })?;
            }
            let capabilities = SECURITY_CAPABILITIES {
                AppContainerSid: sid.0,
                Capabilities: ptr::null_mut(),
                CapabilityCount: 0,
                Reserved: 0,
            };
            let jobs = [job.0.as_raw_handle()];
            let mut environment = Vec::new();
            for (name, value) in start.environment {
                let mut pair = OsString::from(name);
                pair.push("=");
                pair.push(value);
                environment.extend(wide(pair));
            }
            environment.push(0);
            let mut table = descriptor_table(start.descriptors);
            let mut line = wide(start.command_line);
            let (exe, directory) = (wide(start.exe), wide(start.directory));
            let stdio = |n: usize| start.descriptors[n].unwrap_or(ptr::null_mut());
            let flags = EXTENDED_STARTUPINFO_PRESENT
                | CREATE_UNICODE_ENVIRONMENT
                | CREATE_SUSPENDED
                | DETACHED_PROCESS;
            // SAFETY: `list` has the size that the system asked for and is deleted after its last use. The attributes,
            // the texts and the table, which all outlive the calls, have the types that the attributes ask for.
            // The two handles that come back are owned by nobody else.
            unsafe {
                let mut size = 0;
                InitializeProcThreadAttributeList(ptr::null_mut(), 3, 0, &mut size);
                let mut buffer = vec![0u64; size.div_ceil(8)];
                let list: LPPROC_THREAD_ATTRIBUTE_LIST = buffer.as_mut_ptr().cast();
                check(InitializeProcThreadAttributeList(list, 3, 0, &mut size))?;
                let set = |what: u32, value: *const c_void, size: usize| {
                    let (what, old) = (what as usize, ptr::null_mut());
                    check(UpdateProcThreadAttribute(
                        list,
                        0,
                        what,
                        value,
                        size,
                        old,
                        ptr::null(),
                    ))
                };
                let mut info: STARTUPINFOEXW = zeroed();
                info.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
                info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                info.StartupInfo.hStdInput = stdio(0);
                info.StartupInfo.hStdOutput = stdio(1);
                info.StartupInfo.hStdError = stdio(2);
                info.StartupInfo.cbReserved2 = table.len() as u16;
                info.StartupInfo.lpReserved2 = table.as_mut_ptr();
                info.lpAttributeList = list;
                let mut made: PROCESS_INFORMATION = zeroed();
                let inherited = size_of_val(handles.as_slice());
                let sandbox = (&raw const capabilities).cast();
                let result = set(
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                    handles.as_ptr().cast(),
                    inherited,
                )
                .and_then(|()| {
                    let size = size_of::<SECURITY_CAPABILITIES>();
                    set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, sandbox, size)
                })
                .and_then(|()| {
                    let size = size_of_val(&jobs);
                    set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_ptr().cast(), size)
                })
                .and_then(|()| {
                    check(CreateProcessW(
                        exe.as_ptr(),
                        line.as_mut_ptr(),
                        ptr::null(),
                        ptr::null(),
                        1,
                        flags,
                        environment.as_ptr().cast(),
                        directory.as_ptr(),
                        (&raw const info).cast(),
                        &mut made,
                    ))
                });
                DeleteProcThreadAttributeList(list);
                result?;
                Ok(Self {
                    process: OwnedHandle::from_raw_handle(made.hProcess),
                    thread: OwnedHandle::from_raw_handle(made.hThread),
                })
            }
        }

        /// Asks the system, not the child: it is in this AppContainer without a capability, and in this job with
        /// these limits.
        pub fn is_confined(&self, sid: &Sid, job: &Job, limits: Limits) -> io::Result<bool> {
            let process = self.process.as_raw_handle();
            let mut in_job = 0;
            // SAFETY: both handles are open, and the calls only write to the values given.
            let token = unsafe {
                check(IsProcessInJob(process, job.0.as_raw_handle(), &mut in_job))?;
                let mut token = ptr::null_mut();
                check(OpenProcessToken(process, TOKEN_QUERY, &mut token))?;
                OwnedHandle::from_raw_handle(token)
            };
            let contained = token_information(&token, TokenIsAppContainer)?;
            let container = token_information(&token, TokenAppContainerSid)?;
            let capabilities = token_information(&token, TokenCapabilities)?;
            // SAFETY: each class fills the buffer with the structure named here, and the SID in it points into the buffer.
            let own = unsafe {
                let container = (*container.as_ptr().cast::<TOKEN_APPCONTAINER_INFORMATION>())
                    .TokenAppContainer;
                *contained.as_ptr().cast::<u32>() != 0
                    && (*capabilities.as_ptr().cast::<TOKEN_GROUPS>()).GroupCount == 0
                    && !container.is_null()
                    && EqualSid(container, sid.0) != 0
            };
            Ok(own && in_job != 0 && job.limits()? == Some(limits))
        }

        pub fn resume(&self) -> io::Result<()> {
            // SAFETY: the thread's handle is open.
            match unsafe { ResumeThread(self.thread.as_raw_handle()) } {
                u32::MAX => Err(io::Error::last_os_error()),
                _ => Ok(()),
            }
        }

        /// Waits for its end and returns its exit code, or `None` as soon as the parent of this process has ended.
        pub fn wait(&self, parent: &Parent) -> io::Result<Option<i32>> {
            let (process, mut code) = (self.process.as_raw_handle(), 0);
            let either = [process, parent.0.as_raw_handle()];
            // SAFETY: the handles are open, and the last call only writes to `code`.
            unsafe {
                match WaitForMultipleObjects(2, either.as_ptr(), 0, INFINITE) {
                    WAIT_OBJECT_0 => check(GetExitCodeProcess(process, &mut code))?,
                    1 => return Ok(None),
                    _ => return Err(io::Error::last_os_error()),
                }
            }
            Ok(Some(code as i32))
        }
    }

    /// In units that are aligned for every structure of the token classes.
    fn token_information(
        token: &OwnedHandle,
        class: TOKEN_INFORMATION_CLASS,
    ) -> io::Result<Vec<u64>> {
        let (token, mut size) = (token.as_raw_handle(), 0);
        // SAFETY: the first call only asks for the size, and the second writes at most that much into the buffer.
        unsafe {
            GetTokenInformation(token, class, ptr::null_mut(), 0, &mut size);
            let mut buffer = vec![0u64; (size as usize).div_ceil(8).max(2)];
            let to = buffer.as_mut_ptr().cast();
            check(GetTokenInformation(token, class, to, size, &mut size))?;
            Ok(buffer)
        }
    }
}
