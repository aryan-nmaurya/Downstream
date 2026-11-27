#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod process;
mod telemetry;

use process::{
    Jobs, cancel_job, engine_info, forget_job, job_output, open_folder, pick_folder, start_job,
};

#[tauri::command]
fn open_yt_dlp_project() -> Result<(), String> {
    const URL: &str = "https://github.com/yt-dlp/yt-dlp";
    #[cfg(windows)]
    {
        use std::ptr::null;
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

        let url: Vec<u16> = URL.encode_utf16().chain(Some(0)).collect();
        // ShellExecuteW opens this fixed URL using the system's registered browser.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                null(),
                url.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            return Err("Could not open the yt-dlp project in your browser.".into());
        }
    }
    #[cfg(unix)]
    {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        std::process::Command::new(opener)
            .arg(URL)
            .spawn()
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .runtime(tauri_runtime_wry::Wry::default())
        .manage(Jobs::default())
        .invoke_handler(tauri::generate_handler![
            engine_info,
            start_job,
            job_output,
            cancel_job,
            forget_job,
            pick_folder,
            open_folder,
            open_yt_dlp_project,
            telemetry::network_outbound
        ])
        .run(tauri::generate_context!())
        .expect("could not start Downstream");
}
