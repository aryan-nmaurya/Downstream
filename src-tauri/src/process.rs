use crate::telemetry::{Processing, ProcessingMonitor};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    env,
    fs::OpenOptions,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

const LOG_CAPACITY: usize = 4_096;
const LOG_BYTES: usize = 8 * 1024 * 1024;
const RECORD_BYTES: usize = 8_192;

#[derive(Default)]
pub struct Jobs {
    next_id: AtomicU64,
    entries: Mutex<HashMap<u64, Arc<Job>>>,
}

#[derive(Default)]
struct Job {
    view: Mutex<JobView>,
    stop: AtomicBool,
}

#[derive(Default)]
struct JobView {
    output: VecDeque<Record>,
    bytes: usize,
    next: u64,
    exit: Option<Exit>,
    processing: Option<Processing>,
}

#[derive(Clone, Serialize)]
struct Exit {
    code: Option<i32>,
    canceled: bool,
    error: Option<String>,
}

#[derive(Clone, Serialize)]
struct Record {
    sequence: u64,
    stream: &'static str,
    text: String,
}

#[derive(Serialize)]
pub struct Snapshot {
    output: Vec<Record>,
    next: u64,
    dropped: u64,
    exit: Option<Exit>,
    processing: Option<Processing>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    args: Vec<String>,
    executable: Option<String>,
    directory: Option<PathBuf>,
    stdin: Option<String>,
    stdout_file: Option<PathBuf>,
    #[serde(default)]
    monitor: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    version: String,
    executable: String,
    help: String,
    ffmpeg: Option<String>,
    js_runtime: Option<String>,
    download_directory: String,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn executable(name: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    let filename = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    env::split_paths(&paths)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(&filename))
        .find(|path| path.is_file())
}

fn workspace_tool(path: &str) -> Option<PathBuf> {
    let program = env::current_exe().ok()?;
    let program_dir = program.parent()?;
    program
        .ancestors()
        .skip(1)
        .filter(|ancestor| {
            *ancestor == program_dir || ancestor.join("src-tauri/tauri.conf.json").is_file()
        })
        .map(|ancestor| ancestor.join("tools").join(path))
        .find(|candidate| candidate.exists())
}

fn command(program: &Path) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

fn bundled_tool(name: &str) -> Option<PathBuf> {
    let file = env::current_exe()
        .ok()?
        .parent()?
        .join("runtime")
        .join(format!("{name}.exe"));
    file.is_file().then_some(file)
}

fn ffmpeg_binary() -> Option<PathBuf> {
    let local = if cfg!(windows) {
        "ffmpeg/ffmpeg.exe"
    } else {
        "ffmpeg/ffmpeg"
    };
    bundled_tool("ffmpeg")
        .or_else(|| workspace_tool(local))
        .or_else(|| executable("ffmpeg"))
}

fn engine(override_path: Option<&str>) -> Result<(Command, String), String> {
    if let Some(path) = override_path.filter(|path| !path.is_empty()) {
        let path = Path::new(path);
        if !path.is_absolute() || !path.is_file() {
            return Err("Choose an absolute path to a yt-dlp executable.".into());
        }
        if cfg!(windows)
            && !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Err("Choose a Windows .exe file.".into());
        }
        return Ok((command(path), path.display().to_string()));
    }
    if let Some(path) = bundled_tool("yt-dlp") {
        return Ok((command(&path), path.display().to_string()));
    }
    if let (Some(python), Some(packages)) = (executable("python"), workspace_tool("python/yt_dlp"))
        && let Some(packages) = packages.parent()
    {
        let mut command = command(&python);
        command.args(["-m", "yt_dlp"]).env("PYTHONPATH", packages);
        return Ok((
            command,
            format!("{} -m yt_dlp ({})", python.display(), packages.display()),
        ));
    }
    let path = executable("yt-dlp")
        .ok_or("yt-dlp was not found on PATH. Set its executable in Settings.")?;
    Ok((command(&path), path.display().to_string()))
}

fn configure(command: &mut Command) {
    command
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .env("NO_COLOR", "1");
    let preferred = [bundled_tool("node"), ffmpeg_binary()];
    let inherited = env::var_os("PATH").unwrap_or_default();
    let directories = preferred
        .iter()
        .filter_map(|path| path.as_ref()?.parent().map(Path::to_path_buf));
    if let Ok(path) = env::join_paths(directories.chain(env::split_paths(&inherited))) {
        command.env("PATH", path);
    }
}

fn probe(path: Option<&str>, flag: &str) -> Result<String, String> {
    let (mut command, _) = engine(path)?;
    configure(&mut command);
    let output = command
        .args(["--ignore-config", flag])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_owned())
}

fn home_directory() -> PathBuf {
    env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .or_else(|| env::current_dir().ok())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn engine_info(
    executable_path: Option<String>,
    app: AppHandle,
) -> Result<EngineInfo, String> {
    let downloads = app
        .path()
        .download_dir()
        .unwrap_or_else(|_| home_directory().join("Downloads"));
    tauri::async_runtime::spawn_blocking(move || {
        let path = executable_path.as_deref();
        let (_, engine_label) = engine(path)?;
        let js_runtime = ["deno", "node", "quickjs", "bun"]
            .into_iter()
            .find(|name| bundled_tool(name).is_some() || executable(name).is_some())
            .map(str::to_owned);
        Ok(EngineInfo {
            version: probe(path, "--version")?,
            help: probe(path, "--help")?,
            executable: engine_label,
            ffmpeg: ffmpeg_binary().map(|path| path.display().to_string()),
            js_runtime,
            download_directory: downloads.display().to_string(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn pick_folder(directory: Option<PathBuf>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new();
        if let Some(path) = directory.filter(|path| path.is_dir()) {
            dialog = dialog.set_directory(path);
        }
        dialog.pick_folder().map(|path| path.display().to_string())
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn open_folder(directory: PathBuf) -> Result<(), String> {
    if !directory.is_absolute() || !directory.is_dir() {
        return Err("The output folder does not exist.".into());
    }
    let opener = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(opener)
        .arg(directory)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

impl Jobs {
    fn get(&self, id: u64) -> Result<Arc<Job>, String> {
        lock(&self.entries)
            .get(&id)
            .cloned()
            .ok_or_else(|| "Job no longer exists.".into())
    }
}

#[tauri::command]
pub fn start_job(request: Request, jobs: State<'_, Jobs>) -> Result<u64, String> {
    if request.args.is_empty() {
        return Err("Add at least one argument or source.".into());
    }
    if request.args.iter().any(|arg| arg.contains('\0')) {
        return Err("Arguments cannot contain NUL characters.".into());
    }
    if request
        .directory
        .as_ref()
        .is_some_and(|directory| !directory.is_absolute())
        || request
            .stdout_file
            .as_ref()
            .is_some_and(|file| !file.is_absolute())
    {
        return Err("The working directory and stdout file must use absolute paths.".into());
    }
    let (mut command, _) = engine(request.executable.as_deref())?;
    configure(&mut command);
    let id = jobs.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let job = Arc::new(Job::default());
    let worker = Arc::clone(&job);
    let mut entries = lock(&jobs.entries);
    thread::Builder::new()
        .name(format!("yt-dlp-{id}"))
        .spawn(move || {
            let exit = run_job(command, request, &worker).unwrap_or_else(|error| Exit {
                code: None,
                canceled: false,
                error: Some(error.to_string()),
            });
            lock(&worker.view).exit = Some(exit);
        })
        .map_err(|error| error.to_string())?;
    entries.insert(id, job);
    Ok(id)
}

#[tauri::command]
pub fn job_output(id: u64, after: u64, jobs: State<'_, Jobs>) -> Result<Snapshot, String> {
    let job = jobs.get(id)?;
    let view = lock(&job.view);
    let oldest = view
        .output
        .front()
        .map_or(view.next, |record| record.sequence);
    Ok(Snapshot {
        output: view
            .output
            .iter()
            .filter(|record| record.sequence >= after)
            .cloned()
            .collect(),
        next: view.next,
        dropped: oldest.saturating_sub(after),
        exit: view.exit.clone(),
        processing: view.processing.clone(),
    })
}

#[tauri::command]
pub fn cancel_job(id: u64, jobs: State<'_, Jobs>) -> Result<(), String> {
    jobs.get(id)?.stop.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn forget_job(id: u64, jobs: State<'_, Jobs>) {
    let mut entries = lock(&jobs.entries);
    if entries
        .get(&id)
        .is_some_and(|job| lock(&job.view).exit.is_some())
    {
        entries.remove(&id);
    }
}

fn append(job: &Job, stream: &'static str, text: String) {
    let mut view = lock(&job.view);
    while view.output.len() >= LOG_CAPACITY || view.bytes + text.len() > LOG_BYTES {
        if let Some(oldest) = view.output.pop_front() {
            view.bytes -= oldest.text.len();
        } else {
            break;
        }
    }
    let sequence = view.next;
    view.next += 1;
    view.bytes += text.len();
    view.output.push_back(Record {
        sequence,
        stream,
        text,
    });
}

fn drain(mut reader: impl Read, job: &Job, stream: &'static str) {
    let mut record = Vec::new();
    let mut chunk = [0; 8_192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                for &byte in &chunk[..count] {
                    if byte == b'\r' || byte == b'\n' {
                        if !record.is_empty() {
                            append(job, stream, String::from_utf8_lossy(&record).into_owned());
                            record.clear();
                        }
                    } else {
                        record.push(byte);
                        if record.len() >= RECORD_BYTES {
                            append(job, stream, String::from_utf8_lossy(&record).into_owned());
                            record.clear();
                        }
                    }
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => {
                append(job, "app", format!("Could not read {stream}: {error}"));
                break;
            }
        }
    }
    if !record.is_empty() {
        append(job, stream, String::from_utf8_lossy(&record).into_owned());
    }
}

fn run_job(mut command: Command, request: Request, job: &Job) -> io::Result<Exit> {
    if job.stop.load(Ordering::Relaxed) {
        return Ok(Exit {
            code: None,
            canceled: true,
            error: None,
        });
    }
    if let Some(directory) = request.directory {
        if !directory.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                format!("Working directory does not exist: {}", directory.display()),
            ));
        }
        command.current_dir(directory);
    }
    let monitor = if request.monitor && request.stdout_file.is_none() {
        match ProcessingMonitor::new(&mut command) {
            Ok(monitor) => Some(monitor),
            Err(error) => {
                append(
                    job,
                    "app",
                    format!("Detailed transfer metrics unavailable: {error}"),
                );
                None
            }
        }
    } else {
        None
    };
    let stdout = match request.stdout_file {
        Some(path) => {
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|error| {
                    io::Error::new(
                        error.kind(),
                        format!("Could not create stdout file {}: {error}", path.display()),
                    )
                })?;
            Stdio::from(file)
        }
        None => Stdio::piped(),
    };
    command
        .args(request.args)
        .stdout(stdout)
        .stderr(Stdio::piped())
        .stdin(if request.stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        });
    Tree::prepare(&mut command);
    let mut child = command.spawn()?;
    let tree = match Tree::attach(&child) {
        Ok(tree) => tree,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::other(format!(
                "Could not monitor the yt-dlp process tree: {error}"
            )));
        }
    };
    let status = thread::scope(|workers| {
        if let Some(stdout) = child.stdout.take() {
            workers.spawn(move || drain(stdout, job, "stdout"));
        }
        if let Some(stderr) = child.stderr.take() {
            workers.spawn(move || drain(stderr, job, "stderr"));
        }
        if let (Some(mut stdin), Some(value)) = (child.stdin.take(), request.stdin) {
            workers.spawn(move || {
                if let Err(error) = stdin.write_all(value.as_bytes())
                    && error.kind() != io::ErrorKind::BrokenPipe
                {
                    append(job, "app", format!("Could not write stdin: {error}"));
                }
            });
        }
        let result = loop {
            if let Some(processing) = monitor.as_ref().and_then(ProcessingMonitor::sample) {
                let mut view = lock(&job.view);
                if view.processing.as_ref() != Some(&processing) {
                    view.processing = Some(processing);
                }
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok((status, false)),
                Err(error) => {
                    tree.stop();
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(error);
                }
                Ok(None) if job.stop.load(Ordering::Relaxed) => {
                    tree.stop();
                    let _ = child.kill();
                    break child.wait().map(|status| (status, true));
                }
                Ok(None) => thread::sleep(Duration::from_millis(80)),
            }
        };
        drop(tree);
        result
    })?;
    Ok(Exit {
        code: status.0.code(),
        canceled: status.1,
        error: None,
    })
}

#[cfg(windows)]
mod tree {
    use super::*;
    use std::{mem::size_of, os::windows::io::AsRawHandle, ptr::null};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject, TerminateJobObject,
        },
    };

    pub struct Tree(HANDLE);

    impl Tree {
        pub fn prepare(_: &mut Command) {}

        pub fn attach(child: &std::process::Child) -> io::Result<Self> {
            let handle = unsafe { CreateJobObjectW(null(), null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let tree = Self(handle);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // The limit structure and child handle stay valid for both synchronous calls.
            let configured = unsafe {
                SetInformationJobObject(
                    tree.0,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&limits).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ) != 0
                    && AssignProcessToJobObject(tree.0, child.as_raw_handle()) != 0
            };
            configured
                .then_some(tree)
                .ok_or_else(io::Error::last_os_error)
        }

        pub fn stop(&self) {
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

#[cfg(unix)]
mod tree {
    use super::*;
    use std::os::unix::process::CommandExt;

    pub struct Tree(libc::pid_t);

    impl Tree {
        pub fn prepare(command: &mut Command) {
            command.process_group(0);
        }

        pub fn attach(child: &std::process::Child) -> io::Result<Self> {
            Ok(Self(child.id() as libc::pid_t))
        }

        pub fn stop(&self) {
            unsafe {
                libc::kill(-self.0, libc::SIGKILL);
            }
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            self.stop();
        }
    }
}

use tree::Tree;
