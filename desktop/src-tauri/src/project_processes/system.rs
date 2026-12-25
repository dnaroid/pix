//! macOS process inspection through libproc and sysctl. No helper
//! process is spawned, so a sample never lists itself.

use std::{ffi::c_void, io, mem, path::PathBuf, ptr};

/// Layout of `struct socket_fdinfo` from `<sys/proc_info.h>` (LP64), which the
/// libc crate does not declare. The kernel must return exactly this size.
const SOCKET_FDINFO_SIZE: usize = 792;
const SOCKET_KIND_OFFSET: usize = 256;
const SOCKET_LOCAL_PORT_OFFSET: usize = 268;
const SOCKET_TCP_STATE_OFFSET: usize = 344;
const PROC_PIDFDSOCKETINFO: libc::c_int = 3;
const SOCKINFO_TCP: i32 = 2;
const TSI_S_LISTEN: i32 = 1;

pub struct ProcessEntry {
    pub pid: u32,
    pub ppid: u32,
    pub started_at_ms: u64,
    pub name: String,
    pub cwd: Option<PathBuf>,
}

pub struct ProcessUsage {
    pub cpu_time_ms: f64,
    pub memory_bytes: u64,
}

/// Live processes this user may inspect. Processes that exit mid-scan and
/// processes of other users are skipped.
pub fn entries() -> io::Result<Vec<ProcessEntry>> {
    let expected = unsafe { libc::proc_listallpids(ptr::null_mut(), 0) };
    if expected <= 0 {
        return Err(io::Error::last_os_error());
    }
    // Leave room for processes created between the two calls.
    let mut pids = vec![0i32; expected as usize + 128];
    let count = unsafe {
        libc::proc_listallpids(
            pids.as_mut_ptr().cast(),
            (pids.len() * mem::size_of::<i32>()) as libc::c_int,
        )
    };
    if count <= 0 {
        return Err(io::Error::last_os_error());
    }
    pids.truncate(count as usize);
    Ok(pids
        .into_iter()
        .filter(|pid| *pid > 0)
        .filter_map(entry)
        .collect())
}

/// Start time of a live process; with the PID it identifies the process.
pub fn started_at_ms(pid: u32) -> Option<u64> {
    live_info(i32::try_from(pid).ok()?).map(|info| start_time_ms(&info))
}

fn live_info(pid: i32) -> Option<libc::proc_bsdinfo> {
    let info: libc::proc_bsdinfo = pid_info(pid, libc::PROC_PIDTBSDINFO)?;
    (info.pbi_status != libc::SZOMB).then_some(info)
}

fn start_time_ms(info: &libc::proc_bsdinfo) -> u64 {
    info.pbi_start_tvsec * 1000 + info.pbi_start_tvusec / 1000
}

fn entry(pid: i32) -> Option<ProcessEntry> {
    let info = live_info(pid)?;
    let long_name = chars_to_string(&info.pbi_name);
    Some(ProcessEntry {
        pid: pid as u32,
        ppid: info.pbi_ppid,
        started_at_ms: start_time_ms(&info),
        name: if long_name.is_empty() {
            chars_to_string(&info.pbi_comm)
        } else {
            long_name
        },
        cwd: working_directory(pid),
    })
}

fn working_directory(pid: i32) -> Option<PathBuf> {
    let info: libc::proc_vnodepathinfo = pid_info(pid, libc::PROC_PIDVNODEPATHINFO)?;
    let path = bytes_until_nul(info.pvi_cdir.vip_path.iter().flatten().copied());
    if path.is_empty() {
        return None;
    }
    use std::os::unix::ffi::OsStringExt;
    Some(PathBuf::from(std::ffi::OsString::from_vec(path)))
}

pub fn executable(pid: u32) -> Option<PathBuf> {
    let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let written = unsafe {
        libc::proc_pidpath(
            i32::try_from(pid).ok()?,
            buffer.as_mut_ptr().cast(),
            buffer.len() as u32,
        )
    };
    if written <= 0 {
        return None;
    }
    buffer.truncate(written as usize);
    use std::os::unix::ffi::OsStringExt;
    Some(PathBuf::from(std::ffi::OsString::from_vec(buffer)))
}

pub fn usage(pid: u32) -> Option<ProcessUsage> {
    let info: libc::proc_taskallinfo = pid_info(pid as i32, libc::PROC_PIDTASKALLINFO)?;
    let ticks = info.ptinfo.pti_total_user + info.ptinfo.pti_total_system;
    Some(ProcessUsage {
        cpu_time_ms: ticks as f64 * nanoseconds_per_tick() / 1_000_000.0,
        memory_bytes: info.ptinfo.pti_resident_size,
    })
}

/// Task times are Mach ticks: 1 ns on Intel, 125/3 ns on Apple Silicon.
#[allow(deprecated)]
fn nanoseconds_per_tick() -> f64 {
    let mut timebase = libc::mach_timebase_info { numer: 0, denom: 0 };
    let result = unsafe { libc::mach_timebase_info(&mut timebase) };
    if result != 0 || timebase.denom == 0 {
        return 1.0;
    }
    f64::from(timebase.numer) / f64::from(timebase.denom)
}

/// Distinct TCP ports the process listens on, ascending.
pub fn listening_ports(pid: u32) -> Vec<u16> {
    let pid = pid as i32;
    let entry_size = mem::size_of::<libc::proc_fdinfo>();
    let needed = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDLISTFDS, 0, ptr::null_mut(), 0) };
    if needed <= 0 {
        return Vec::new();
    }
    let capacity = needed as usize / entry_size + 16;
    let mut descriptors: Vec<libc::proc_fdinfo> = Vec::with_capacity(capacity);
    let written = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDLISTFDS,
            0,
            descriptors.as_mut_ptr().cast(),
            (capacity * entry_size) as libc::c_int,
        )
    };
    if written <= 0 {
        return Vec::new();
    }
    // The kernel initialised exactly `written` bytes of plain integers.
    unsafe { descriptors.set_len((written as usize / entry_size).min(capacity)) };
    let mut ports: Vec<u16> = descriptors
        .iter()
        .filter(|descriptor| descriptor.proc_fdtype == libc::PROX_FDTYPE_SOCKET as u32)
        .filter_map(|descriptor| listening_port(pid, descriptor.proc_fd))
        .collect();
    ports.sort_unstable();
    ports.dedup();
    ports
}

fn listening_port(pid: i32, descriptor: i32) -> Option<u16> {
    // u64 storage keeps the buffer aligned like the C structure.
    let mut buffer = [0u64; SOCKET_FDINFO_SIZE / 8];
    let written = unsafe {
        libc::proc_pidfdinfo(
            pid,
            descriptor,
            PROC_PIDFDSOCKETINFO,
            buffer.as_mut_ptr().cast(),
            SOCKET_FDINFO_SIZE as libc::c_int,
        )
    };
    if written as usize != SOCKET_FDINFO_SIZE {
        return None;
    }
    let bytes =
        unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), SOCKET_FDINFO_SIZE) };
    let int = |offset: usize| i32::from_ne_bytes(bytes[offset..offset + 4].try_into().unwrap());
    if int(SOCKET_KIND_OFFSET) != SOCKINFO_TCP || int(SOCKET_TCP_STATE_OFFSET) != TSI_S_LISTEN {
        return None;
    }
    // The port is stored in network byte order in the first half of an int.
    let port = u16::from_be_bytes([
        bytes[SOCKET_LOCAL_PORT_OFFSET],
        bytes[SOCKET_LOCAL_PORT_OFFSET + 1],
    ]);
    (port != 0).then_some(port)
}

/// Reads process arguments, reusing one kernel-sized buffer per sample.
pub struct ArgumentReader {
    buffer: Vec<u8>,
}

impl ArgumentReader {
    pub fn new() -> Self {
        let mut limit: libc::c_int = 0;
        let mut size = mem::size_of::<libc::c_int>();
        let mut mib = [libc::CTL_KERN, libc::KERN_ARGMAX];
        let result = unsafe {
            libc::sysctl(
                mib.as_mut_ptr(),
                mib.len() as libc::c_uint,
                (&mut limit as *mut libc::c_int).cast(),
                &mut size,
                ptr::null_mut(),
                0,
            )
        };
        let capacity = if result == 0 && limit > 0 {
            limit as usize
        } else {
            1024 * 1024
        };
        Self {
            buffer: vec![0; capacity],
        }
    }

    pub fn read(&mut self, pid: u32) -> Option<Vec<String>> {
        let mut size = self.buffer.len();
        let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as libc::c_int];
        let result = unsafe {
            libc::sysctl(
                mib.as_mut_ptr(),
                mib.len() as libc::c_uint,
                self.buffer.as_mut_ptr().cast(),
                &mut size,
                ptr::null_mut(),
                0,
            )
        };
        if result != 0 {
            return None;
        }
        parse_arguments(&self.buffer[..size.min(self.buffer.len())])
    }
}

/// `KERN_PROCARGS2` holds argc, the executable path, padding, argv and then the
/// environment. Only argc strings are read, so the environment never leaks.
fn parse_arguments(bytes: &[u8]) -> Option<Vec<String>> {
    let argc = i32::from_ne_bytes(bytes.get(..4)?.try_into().ok()?);
    let argc = usize::try_from(argc).ok()?;
    let rest = &bytes[4..];
    let path_end = rest.iter().position(|byte| *byte == 0)?;
    let padding = rest[path_end..].iter().position(|byte| *byte != 0)?;
    let arguments: Vec<String> = rest[path_end + padding..]
        .split(|byte| *byte == 0)
        .take(argc)
        .map(|argument| String::from_utf8_lossy(argument).into_owned())
        .collect();
    (!arguments.is_empty()).then_some(arguments)
}

fn pid_info<T>(pid: i32, flavor: libc::c_int) -> Option<T> {
    // Used only with plain C structures, for which all-zero bytes are valid.
    let mut info: T = unsafe { mem::zeroed() };
    let size = mem::size_of::<T>() as libc::c_int;
    let written =
        unsafe { libc::proc_pidinfo(pid, flavor, 0, (&mut info as *mut T).cast::<c_void>(), size) };
    (written == size).then_some(info)
}

fn bytes_until_nul(chars: impl Iterator<Item = libc::c_char>) -> Vec<u8> {
    chars
        .take_while(|char| *char != 0)
        .map(|char| char as u8)
        .collect()
}

fn chars_to_string(chars: &[libc::c_char]) -> String {
    String::from_utf8_lossy(&bytes_until_nul(chars.iter().copied())).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        net::TcpListener,
        process::{Command, Stdio},
    };

    #[test]
    fn arguments_stop_before_the_environment() {
        let mut bytes = 2i32.to_ne_bytes().to_vec();
        bytes.extend_from_slice(b"/bin/tool\0\0\0\0tool\0--flag\0SECRET=value\0");
        assert_eq!(
            parse_arguments(&bytes),
            Some(vec!["tool".to_owned(), "--flag".to_owned()])
        );
        assert_eq!(parse_arguments(&[1, 0]), None);
        assert_eq!(parse_arguments(&0i32.to_ne_bytes()), None);
    }

    #[test]
    fn inspects_a_live_child_with_its_folder_and_arguments() {
        let folder = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let mut child = Command::new("/bin/sleep")
            .arg("30")
            .current_dir(&folder)
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        let found = entries()
            .unwrap()
            .into_iter()
            .find(|entry| entry.pid == child.id());
        let arguments = ArgumentReader::new().read(child.id());
        let usage = usage(child.id());
        let executable = executable(child.id());
        let _ = child.kill();
        let _ = child.wait();

        let found = found.expect("child is listed");
        assert_eq!(executable, Some("/bin/sleep".into()));
        assert_eq!(found.ppid, std::process::id());
        assert_eq!(found.name, "sleep");
        assert_eq!(found.cwd, Some(folder));
        assert!(found.started_at_ms > 0);
        assert_eq!(arguments.unwrap(), ["/bin/sleep", "30"]);
        assert!(usage.unwrap().memory_bytes > 0);
    }

    #[test]
    fn reports_only_listening_ports() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        let client_port = client.local_addr().unwrap().port();
        let ports = listening_ports(std::process::id());
        assert!(ports.contains(&port));
        assert!(!ports.contains(&client_port));
    }
}
