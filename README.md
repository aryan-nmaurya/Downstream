# Downstream

Downstream is a Windows desktop frontend for yt-dlp built with the Tauri 3 alpha and WebView2. It supports multiple sources, playlists, a configurable parallel queue, and live transfer and processing statistics.

## Quick install on Windows x64

1. Download `Downstream_0.2.1_x64-setup.exe` from the [v0.2.1 GitHub release](https://github.com/aryan-nmaurya/Downstream/releases/tag/v0.2.1).
2. Run the installer and follow the setup prompts.
3. Open **Downstream** from the Start menu. Paste a video link and select **Download now**.

The unsigned installer includes yt-dlp, FFmpeg, ffprobe, and Node.js. Windows may show a SmartScreen prompt. Setup can download WebView2 if it is missing.

## Credits

yt-dlp powers Downstream’s downloads. A huge thank-you to the maintainers and contributors who build and maintain the engine. [yt-dlp project](https://github.com/yt-dlp/yt-dlp)

## Build from source

Install Node.js, Rust 1.95 or newer, the MSVC C++ build tools and Windows SDK, and WebView2. Then run these commands from the project directory to prepare the runtime and launch the app.

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/prepare-runtime.ps1
npm.cmd run tauri -- dev
```

Build the Windows executable and NSIS installer with `npm.cmd run package:windows`. It stages yt-dlp, FFmpeg, ffprobe, and Node.js, then includes them in the installer. The installer uses WebView2 and can download it if needed. Run the frontend tests with `npm.cmd test` and the Rust tests with `cargo test --manifest-path src-tauri/Cargo.toml`.

The app prefers the installed runtime alongside its executable, then looks for the workspace engine and FFmpeg tools and finally checks PATH. You can also specify an absolute path to a standalone `yt-dlp.exe` in **Settings**.

Run the following command to install the workspace Python engine with its recommended dependencies.

```powershell
python -m pip install --upgrade --target tools/python "yt-dlp[default]"
```

## Use yt-dlp options

Choose **All yt-dlp options** to search the help from your installed engine. Add the same flag multiple times if yt-dlp supports repeated values. Reorder, edit, and remove the flags in the download form.

Use **Raw arguments** for flags missing from the help, configuration files, plugins, update commands, batch jobs, or shell-free argument entry. Enter one argument per line. Use a JSON-quoted string to pass leading or trailing spaces, an empty argument, or literal quote characters. Turn on **Run exact arguments** to pass only those tokens. Use the working-directory and standard-input fields when required by your command. To save binary stdout, such as with `-o -`, choose a new absolute path in the stdout field.

## Manage transfers

Choose **Transfers** for current download speed, transferred bytes, ETA, live output, and FFmpeg merge or conversion speed as a multiple of real time. **Upload speed** is the Windows system-wide outbound interface rate. Downstream downloads media and reports that rate as a network measurement.

**Add to queue** holds a job until you choose **Run** or **Start queue**. **Download now** starts when a slot is available. Set the number of parallel jobs in **Settings** and the speed cap in the download form. Pausing a guided job stops the current process and keeps bytes already written to its partial files. Resume continues from those files when the server and download configuration support it. Bytes still held in memory may be downloaded again.

Queued and paused jobs, retries, and process logs are available for the current session. Finished run status and timestamps are saved locally. Exact arguments preserve the command settings you enter. Detailed FFmpeg telemetry is enabled for guided downloads.
