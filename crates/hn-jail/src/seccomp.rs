//! The seccomp filters of a Linux child (docs/architecture/07-sandbox-and-egress.md, "Linux system calls").
//! They are deny lists: a runtime such as Bun needs too many calls for an allow list to stay correct.

use crate::profile::Network;
use seccompiler::{
    BpfProgram, Error, SeccompAction, SeccompCmpArgLen, SeccompCmpOp, SeccompCondition,
    SeccompFilter, SeccompRule, apply_filter,
};
use std::collections::BTreeMap;

/// Refused whatever the arguments are.
const DENIED: &[libc::c_long] = &[
    // Its requests skip these filters, and it can open sockets.
    libc::SYS_io_uring_setup,
    libc::SYS_io_uring_enter,
    libc::SYS_io_uring_register,
    // Other processes.
    libc::SYS_ptrace,
    libc::SYS_process_vm_readv,
    libc::SYS_process_vm_writev,
    libc::SYS_pidfd_getfd,
    libc::SYS_kcmp,
    // Namespaces and mounts.
    libc::SYS_unshare,
    libc::SYS_setns,
    libc::SYS_mount,
    libc::SYS_umount2,
    libc::SYS_pivot_root,
    libc::SYS_chroot,
    libc::SYS_open_tree,
    libc::SYS_move_mount,
    libc::SYS_fsopen,
    libc::SYS_fsconfig,
    libc::SYS_fsmount,
    libc::SYS_fspick,
    libc::SYS_mount_setattr,
    OPEN_TREE_ATTR,
    // It runs a program from memory, where Landlock has no path to check.
    libc::SYS_execveat,
    // Files by handle, which skips the path checks.
    libc::SYS_name_to_handle_at,
    libc::SYS_open_by_handle_at,
    // Kernel interfaces with a long record of bugs.
    libc::SYS_bpf,
    libc::SYS_perf_event_open,
    libc::SYS_userfaultfd,
    libc::SYS_add_key,
    libc::SYS_request_key,
    libc::SYS_keyctl,
    // Administration. The child has no capability for these either.
    libc::SYS_init_module,
    libc::SYS_finit_module,
    libc::SYS_delete_module,
    libc::SYS_kexec_load,
    libc::SYS_kexec_file_load,
    libc::SYS_reboot,
    libc::SYS_swapon,
    libc::SYS_swapoff,
    libc::SYS_acct,
    libc::SYS_quotactl,
    libc::SYS_quotactl_fd,
    libc::SYS_fanotify_init,
    libc::SYS_settimeofday,
    libc::SYS_clock_settime,
    libc::SYS_clock_adjtime,
    libc::SYS_adjtimex,
    libc::SYS_syslog,
];

/// `clone` may start threads and processes, never a namespace.
const NAMESPACE_FLAGS: [libc::c_int; 7] = [
    libc::CLONE_NEWNS,
    libc::CLONE_NEWCGROUP,
    libc::CLONE_NEWUTS,
    libc::CLONE_NEWIPC,
    libc::CLONE_NEWUSER,
    libc::CLONE_NEWPID,
    libc::CLONE_NEWNET,
];

/// Linux 6.15; not in libc yet. The same on x86-64 and arm64.
const OPEN_TREE_ATTR: libc::c_long = 467;

/// Type into, or paste on, a terminal: TIOCSTI and TIOCLINUX. The same on x86-64 and arm64; libc types them
/// differently per C library.
const TERMINAL_INPUT: [u64; 2] = [0x5412, 0x541C];

type Rules = BTreeMap<i64, Vec<SeccompRule>>;

/// Installs the filters on this thread, for good. Every program it executes keeps them.
pub fn apply(network: Network) -> Result<(), Error> {
    for filter in filters(network)? {
        apply_filter(&filter)?;
    }
    Ok(())
}

fn filters(network: Network) -> Result<[BpfProgram; 2], Error> {
    let mut denied: Rules = DENIED.iter().map(|call| (*call, vec![])).collect();
    let sockets = match network {
        Network::None => vec![],
        Network::HostSocket => vec![when(0, SeccompCmpOp::Ne, libc::AF_UNIX as u64)?],
    };
    denied.insert(libc::SYS_socket, sockets.clone());
    denied.insert(libc::SYS_socketpair, sockets);
    let namespace = |flag: &libc::c_int| {
        let flag = *flag as u64;
        when(0, SeccompCmpOp::MaskedEq(flag), flag)
    };
    let namespaces = NAMESPACE_FLAGS.iter().map(namespace);
    denied.insert(libc::SYS_clone, namespaces.collect::<Result<_, _>>()?);
    // hostd may run in that terminal.
    let input = TERMINAL_INPUT.map(|request| when(1, SeccompCmpOp::Eq, request));
    denied.insert(
        libc::SYS_ioctl,
        input.into_iter().collect::<Result<_, _>>()?,
    );
    // A filter cannot read clone3's flags. ENOSYS makes the C library fall back to clone.
    let clone3 = Rules::from([(libc::SYS_clone3, vec![])]);
    Ok([
        program(denied, libc::EPERM)?,
        program(clone3, libc::ENOSYS)?,
    ])
}

/// A rule on one argument. The kernel reads each of these as 32 bits, so the filter must too.
fn when(argument: u8, op: SeccompCmpOp, value: u64) -> Result<SeccompRule, Error> {
    let condition = SeccompCondition::new(argument, SeccompCmpArgLen::Dword, op, value);
    SeccompRule::new(vec![condition.map_err(Error::Backend)?]).map_err(Error::Backend)
}

fn program(mut rules: Rules, errno: libc::c_int) -> Result<BpfProgram, Error> {
    #[cfg(target_arch = "x86_64")]
    add_x32(&mut rules);
    #[cfg(not(target_arch = "x86_64"))]
    let _ = &mut rules;
    let filter = SeccompFilter::new(
        rules,
        SeccompAction::Allow,
        SeccompAction::Errno(errno as u32),
        std::env::consts::ARCH.try_into().map_err(Error::Backend)?,
    );
    let filter = filter.map_err(Error::Backend)?;
    BpfProgram::try_from(filter).map_err(Error::Backend)
}

/// The x32 table reaches the same kernel code under other numbers, and the filter's architecture check does not
/// tell it apart. Refuse the same calls there.
#[cfg(target_arch = "x86_64")]
fn add_x32(rules: &mut Rules) {
    const X32: i64 = 0x4000_0000;
    /// (x86-64 number, x32 number) where the two differ.
    const MOVED: [(i64, i64); 6] = [
        (libc::SYS_execveat, 545),
        (libc::SYS_ioctl, 514),
        (libc::SYS_ptrace, 521),
        (libc::SYS_kexec_load, 528),
        (libc::SYS_process_vm_readv, 539),
        (libc::SYS_process_vm_writev, 540),
    ];
    let same = rules.iter().map(|(call, rule)| (call | X32, rule.clone()));
    let moved = MOVED
        .iter()
        .filter_map(|(call, x32)| Some((x32 | X32, rules.get(call)?.clone())));
    let extra: Vec<_> = same.chain(moved).collect();
    rules.extend(extra);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn c_08_filters_compile_for_every_network_mode() {
        for network in [Network::None, Network::HostSocket] {
            assert!(filters(network).unwrap().iter().all(|f| !f.is_empty()));
        }
    }
}
