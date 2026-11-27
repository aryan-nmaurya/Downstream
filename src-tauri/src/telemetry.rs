use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    process::Command,
    time::SystemTime,
};

const PROCESSORS: [(&str, &str); 5] = [
    ("Merger", "Merging"),
    ("ExtractAudio", "Extracting audio"),
    ("VideoRemuxer", "Remuxing"),
    ("VideoConvertor", "Converting"),
    ("EmbedSubtitle", "Embedding subtitles"),
];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Processing {
    stage: &'static str,
    speed: Option<f64>,
    media_seconds: Option<f64>,
    output_bytes: Option<u64>,
    finished: bool,
}

pub struct ProcessingMonitor {
    directory: tempfile::TempDir,
}

impl ProcessingMonitor {
    pub fn new(command: &mut Command) -> std::io::Result<Self> {
        let directory = tempfile::Builder::new().prefix("downstream-").tempdir()?;
        command.args([
            "--progress-template",
            "download:DS:download %(progress.{status,filename,downloaded_bytes,total_bytes,total_bytes_estimate,speed,eta})j\t%(info.{title,id,duration})j",
        ]);
        for (processor, _) in PROCESSORS {
            let target = directory.path().join(format!("{processor}.progress"));
            let target = target.to_string_lossy().replace('\\', "/");
            command.arg("--postprocessor-args").arg(format!(
                "{processor}+ffmpeg_i1:-progress \"{target}\" -stats_period 0.25 -nostats"
            ));
        }
        Ok(Self { directory })
    }

    pub fn sample(&self) -> Option<Processing> {
        PROCESSORS
            .iter()
            .filter_map(|(processor, stage)| {
                let path = self.directory.path().join(format!("{processor}.progress"));
                let mut file = File::open(path).ok()?;
                let metadata = file.metadata().ok()?;
                let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                file.seek(SeekFrom::Start(metadata.len().saturating_sub(8_192)))
                    .ok()?;
                let mut bytes = Vec::new();
                file.take(16_384).read_to_end(&mut bytes).ok()?;
                parse_progress(&String::from_utf8_lossy(&bytes), stage)
                    .map(|progress| (modified, progress))
            })
            .max_by_key(|(modified, _)| *modified)
            .map(|(_, progress)| progress)
    }
}

fn parse_progress(input: &str, stage: &'static str) -> Option<Processing> {
    let (end, marker) = input
        .lines()
        .enumerate()
        .filter(|(_, line)| matches!(line.trim(), "progress=continue" | "progress=end"))
        .last()?;
    let mut data = Processing {
        stage,
        speed: None,
        media_seconds: None,
        output_bytes: None,
        finished: marker.trim() == "progress=end",
    };
    for line in input.lines().take(end) {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim();
        match key {
            "progress" => {
                data.speed = None;
                data.media_seconds = None;
                data.output_bytes = None;
            }
            "speed" => {
                data.speed = value
                    .strip_suffix('x')
                    .and_then(|number| number.parse::<f64>().ok())
                    .filter(|number| number.is_finite() && *number >= 0.0)
            }
            "out_time_us" => {
                data.media_seconds = value
                    .parse::<u64>()
                    .ok()
                    .map(|micros| micros as f64 / 1_000_000.0)
            }
            "total_size" => data.output_bytes = value.parse().ok(),
            _ => {}
        }
    }
    Some(data)
}

#[cfg(windows)]
#[tauri::command]
pub fn network_outbound() -> Result<BTreeMap<String, u64>, String> {
    use std::ptr::{addr_of, null_mut};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        FreeMibTable, GetIfTable2, MIB_IF_ROW2, MIB_IF_TABLE2,
    };

    struct Table(*mut MIB_IF_TABLE2);
    impl Drop for Table {
        fn drop(&mut self) {
            // The Windows allocator owns the interface table.
            unsafe {
                FreeMibTable(self.0.cast());
            }
        }
    }
    let mut pointer = null_mut();
    let result = unsafe { GetIfTable2(&mut pointer) };
    if result != 0 || pointer.is_null() {
        return Err(format!("Network counters unavailable ({result})."));
    }
    let table = Table(pointer);
    // Windows provides NumEntries rows in the trailing array.
    let rows = unsafe {
        let first = addr_of!((*table.0).Table).cast::<MIB_IF_ROW2>();
        std::slice::from_raw_parts(first, (*table.0).NumEntries as usize)
    };
    Ok(rows
        .iter()
        .filter(|row| row.Type != 24 && row.Type != 131 && row.OperStatus == 1)
        .map(|row| (row.InterfaceIndex.to_string(), row.OutOctets))
        .collect())
}

#[cfg(not(windows))]
#[tauri::command]
pub fn network_outbound() -> Result<BTreeMap<String, u64>, String> {
    Err("Network counters are unavailable on this platform.".into())
}

#[cfg(test)]
mod tests {
    use super::parse_progress;

    #[test]
    fn uses_only_the_latest_complete_ffmpeg_sample() {
        let input =
            "total_size=4400\nout_time_us=2000000\nspeed=4x\nprogress=continue\nspeed=50x\n";
        let progress = parse_progress(input, "Merging").unwrap();
        assert_eq!(progress.speed, Some(4.0));
        assert_eq!(progress.media_seconds, Some(2.0));
        assert_eq!(progress.output_bytes, Some(4400));
        let final_sample = format!("{input}total_size=4900\nspeed=N/A\nprogress=end\n");
        let progress = parse_progress(&final_sample, "Merging").unwrap();
        assert!(progress.finished);
        assert_eq!(progress.speed, None);
        assert_eq!(progress.output_bytes, Some(4900));
    }
}
