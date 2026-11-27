import { buildArgs, parseHelp, parseTokens, splitSources } from "./arguments.js";
import { downloadUpdate, duration, outboundRate, size, transferTotals } from "./metrics.js";

const $ = id => document.getElementById(id);
const invoke = (command, args) => {
  if (!window.__TAURI__?.core) return Promise.reject(new Error("Open Downstream as a desktop app to connect to yt-dlp."));
  return window.__TAURI__.core.invoke(command, args);
};
const titles = { new: "New download", queue: "Transfers", history: "History", settings: "Settings" };
const nav = document.querySelectorAll("[data-view]");
const modeButtons = document.querySelectorAll("[data-mode]");
const options = [];
const queue = [];
const recentOutput = new Map();
let settings = readStored("settings", { executable: "", enableRuntime: true, ignoreConfig: false, destination: "" });
let history = readStored("history", []);
let currentView = "new";
let engine = null;
let catalogue = [];
let mode = "video";
const active = new Set();
let selectedLog = null;
let queueEnabled = false;
let toastTimer;
let lastOutbound = null;
let uploadSpeed = null;
const rateHistory = { download: [], upload: [] };

function readStored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(`downstream-${key}`) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(`downstream-${key}`, JSON.stringify(value));
  } catch {
    toast("Local settings could not be saved.");
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, onClick, style = "outline") {
  const node = element("button", text, `button ${style} small`);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function message(id, text, success = false) {
  $(id).textContent = text;
  $(id).classList.toggle("success", success);
  $(id).hidden = !text;
}

function toast(text) {
  clearTimeout(toastTimer);
  $("toast").textContent = text;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 4300);
}

function view(name) {
  if (!Object.hasOwn(titles, name)) name = "new";
  currentView = name;
  document.querySelectorAll(".view").forEach(section => { section.hidden = section.id !== `view-${name}`; });
  nav.forEach(item => {
    if (item.classList.contains("nav-item")) {
      item.classList.toggle("selected", item.dataset.view === name);
      if (item.dataset.view === name) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
  });
  $("breadcrumb").replaceChildren("Workspace ", element("span", "/", "slash"), titles[name]);
  if (location.hash !== `#${name}`) location.hash = name;
  if (name === "queue") renderLog();
  if (name === "queue") renderMetrics();
}

nav.forEach(item => item.addEventListener("click", () => view(item.dataset.view)));
window.addEventListener("hashchange", () => view(location.hash.slice(1)));

function value(id) { return $(id).value; }
function trimmed(id) { return value(id).trim(); }
function label(id) { return $(id).selectedOptions[0].textContent; }
function destination() { return trimmed("destination") || engine?.downloadDirectory || ""; }

function draft() {
  return {
    mode,
    exact: $("raw-mode").checked,
    raw: value("raw-args"),
    ignoreConfig: settings.ignoreConfig,
    runtime: settings.enableRuntime ? engine?.jsRuntime : null,
    destination: destination(),
    playlist: value("playlist"),
    quality: value("quality"),
    container: value("container"),
    audioFormat: value("audio-format"),
    audioQuality: value("audio-quality"),
    format: trimmed("format"),
    subtitles: value("subtitles"),
    languages: trimmed("languages"),
    rateLimit: value("rate-limit"),
    sources: splitSources(value("sources")),
    options,
  };
}

function syncDraft() {
  const exact = $("raw-mode").checked;
  const count = splitSources(value("sources")).length;
  $("source-count").textContent = `${count} ${count === 1 ? "link" : "links"}`;
  for (const item of modeButtons) item.setAttribute("aria-pressed", String(item.dataset.mode === mode));
  $("quality-field").hidden = $("container-field").hidden = mode !== "video";
  $("audio-format-field").hidden = $("audio-quality-field").hidden = mode !== "audio";
  $("format-field").hidden = mode !== "custom";
  $("languages-field").hidden = !value("subtitles");
  document.querySelectorAll(".source-panel textarea, .format-panel :is(input,select,button), #paste-links")
    .forEach(control => { control.disabled = exact; });
  $("download-now").lastChild.textContent = exact ? " Run command" : " Download now";
  $("inspect-formats").disabled = exact;
  $("summary-mode").textContent = exact ? "Exact arguments" : mode[0].toUpperCase() + mode.slice(1);
  $("summary-quality").textContent = exact || mode === "custom" ? "—" : label(mode === "audio" ? "audio-quality" : "quality");
  $("summary-container").textContent = exact || mode === "custom" ? "—" : label(mode === "audio" ? "audio-format" : "container");
  $("summary-playlist").textContent = exact ? "—" : label("playlist");
  $("option-summary").textContent = exact ? "Exact arguments enabled"
    : options.length ? `${options.length} added · edit or add more` : "Search flags and add custom arguments";
  $("added-count").textContent = exact ? "Exact argument mode" : `${options.length} added options`;
}

function optionInput(flag, parameter) {
  const input = element("input");
  input.type = "text";
  input.spellcheck = false;
  input.placeholder = parameter;
  input.setAttribute("aria-label", `${flag} ${parameter}`);
  return input;
}

function renderSelectedOptions() {
  const list = $("selected-options");
  list.hidden = options.length === 0 || $("raw-mode").checked;
  list.replaceChildren();
  for (const [index, option] of options.entries()) {
    const row = element("div", undefined, "selected-row");
    row.append(element("code", option.flag));
    if (option.parameters.length) {
      const inputs = element("div", undefined, "option-values");
      option.parameters.forEach((parameter, index) => {
        const input = optionInput(option.flag, parameter);
        input.value = option.values[index];
        input.addEventListener("input", () => { option.values[index] = input.value; });
        inputs.append(input);
      });
      row.append(inputs);
    }
    for (const [glyph, offset, title] of [["↑", -1, "Move up"], ["↓", 1, "Move down"]]) {
      const control = button(glyph, () => {
        const target = index + offset;
        [options[index], options[target]] = [options[target], options[index]];
        renderSelectedOptions();
      }, "quiet");
      control.disabled = !options[index + offset];
      control.setAttribute("aria-label", `${title} ${option.flag}`);
      row.append(control);
    }
    const remove = button("×", () => {
      options.splice(index, 1);
      renderSelectedOptions();
    }, "quiet danger");
    remove.setAttribute("aria-label", `Remove ${option.flag}`);
    row.append(remove);
    list.append(row);
  }
  syncDraft();
}

function renderCatalogue() {
  const terms = trimmed("option-search").toLowerCase().split(/\s+/u).filter(Boolean);
  const category = value("option-category");
  const results = catalogue.filter(option => {
    const text = `${option.syntax} ${option.description} ${option.category}`.toLowerCase();
    return (!category || category === option.category) && terms.every(term => text.includes(term));
  });
  const list = $("catalogue-results");
  list.replaceChildren();
  list.scrollTop = 0;
  if (!results.length) {
    list.append(element("p", catalogue.length ? "No matching options." : "The engine is unavailable. You can still edit raw arguments.", "quiet-message"));
  }
  const fragment = document.createDocumentFragment();
  for (const option of results) {
    const row = element("article", undefined, "option-result");
    const description = element("div");
    description.append(element("code", option.syntax), element("p", option.description));
    const add = values => {
      options.push({ flag: option.flag, parameters: option.parameters, values });
      renderSelectedOptions();
      $("added-count").textContent = `Added ${option.flag} · ${options.length} total`;
    };
    const openEditor = button("Add", () => {
      if (option.parameters.length === 0) {
        add([]);
        return;
      }
      if (row.querySelector("form")) return;
      const form = element("form");
      const inputs = option.parameters.map(parameter => optionInput(option.flag, parameter));
      const submit = element("button", "Add option", "button primary small");
      submit.type = "submit";
      form.append(...inputs, submit);
      form.addEventListener("submit", event => {
        event.preventDefault();
        add(inputs.map(input => input.value));
        form.remove();
        openEditor.focus();
      });
      row.append(form);
      inputs[0].focus();
    });
    openEditor.setAttribute("aria-label", `Add ${option.flag}`);
    row.append(description, openEditor);
    fragment.append(row);
  }
  list.append(fragment);
  $("catalogue-count").textContent = `${results.length} of ${catalogue.length} options`;
}

function optionsTab(raw) {
  $("catalogue-tab").setAttribute("aria-pressed", String(!raw));
  $("raw-tab").setAttribute("aria-pressed", String(raw));
  $("catalogue-pane").hidden = raw;
  $("raw-pane").hidden = !raw;
  if (!raw) renderCatalogue();
}

let probeGeneration = 0;
async function refreshEngine() {
  const generation = ++probeGeneration;
  $("engine-status").dataset.status = "checking";
  $("engine-version").textContent = "Checking engine…";
  $("settings-version").textContent = "Checking…";
  try {
    const next = await invoke("engine_info", { executablePath: settings.executable || null });
    if (generation !== probeGeneration) return;
    engine = next;
    catalogue = parseHelp(engine.help);
    $("engine-status").dataset.status = "ready";
    $("engine-version").textContent = `v${engine.version}`;
    $("settings-version").textContent = engine.version;
    $("settings-executable").textContent = engine.executable;
    $("settings-ffmpeg").textContent = engine.ffmpeg ?? "Unavailable";
    $("settings-runtime").textContent = engine.jsRuntime ?? "Unavailable";
    $("destination").placeholder = engine.downloadDirectory;
    $("catalogue-version").textContent = `Options from yt-dlp ${engine.version}`;
    message("settings-message", "");
  } catch (error) {
    if (generation !== probeGeneration) return;
    engine = null;
    catalogue = [];
    $("engine-status").dataset.status = "failed";
    $("engine-version").textContent = "Engine unavailable";
    $("settings-version").textContent = "Unavailable";
    for (const id of ["settings-executable", "settings-ffmpeg", "settings-runtime"]) $(id).textContent = "—";
    $("catalogue-version").textContent = "Options from the installed engine";
    message("settings-message", String(error));
  }
  const categories = [...new Set(catalogue.map(option => option.category))];
  $("option-category").replaceChildren(new Option("All categories", ""), ...categories.map(category => new Option(category, category)));
  if ($("options-dialog").open && !$("catalogue-pane").hidden) renderCatalogue();
  syncDraft();
}

function statusText(job) {
  const transfer = job.status === "Running" ? job.phase ?? "Starting" : job.status;
  const percent = job.status === "Running" && job.progress !== null ? ` · ${job.progress.toFixed(1)}%` : "";
  const rate = job.status === "Running" && job.phase === "Downloading" && job.speed !== null ? ` · ${size(job.speed, "/s")}` : "";
  const detail = job.status === "Failed" && Number.isInteger(job.code) ? ` · Exit ${job.code}` : "";
  const when = job.ended ? ` · ${new Date(job.ended).toLocaleString()}` : "";
  return (job.stopping ? job.pauseRequested ? "Pausing" : "Canceling" : transfer) + percent + rate + detail + when;
}

function displayJob(job, mini = false) {
  const row = element("li", undefined, "job-row");
  row.dataset.job = job.key;
  const main = element("div");
  const title = element("div", job.title ?? job.label, "job-title");
  const status = element("div", statusText(job), "job-status");
  status.dataset.status = job.status;
  main.append(title, status);
  if (job.status === "Running") {
    const bar = element("progress");
    bar.max = 100;
    bar.hidden = job.progress === null;
    if (job.progress !== null) bar.value = job.progress;
    bar.setAttribute("aria-label", "Transfer progress");
    main.append(bar);
  }
  row.append(main);
  if (mini) return row;
  const actions = element("div", undefined, "job-actions");
  if (job.status === "Queued" || job.status === "Paused") {
    actions.append(button(job.status === "Paused" ? "Resume" : "Run", () => {
      job.status = "Queued";
      job.ready = true;
      renderJobs();
      pump();
    }));
    const index = queue.indexOf(job);
    const previous = queue.findLastIndex((item, candidate) => candidate < index && item.status === "Queued");
    if (job.status === "Queued" && previous >= 0) {
      actions.append(button("Move up", () => {
        queue.splice(index, 1);
        queue.splice(previous, 0, job);
        renderJobs();
      }, "quiet"));
    }
    actions.append(button("Remove", () => { queue.splice(queue.indexOf(job), 1); renderJobs(); }, "quiet danger"));
  }
  if (active.has(job) || job.status === "Paused" || recentOutput.has(job.key)) {
    actions.append(button("View output", () => {
      selectedLog = recentOutput.get(job.key) ?? job;
      view("queue");
    }));
  }
  if (active.has(job)) {
    if (job.resumable) {
      const pause = button("Pause", () => cancelActive(job, true));
      pause.dataset.pause = "";
      pause.disabled = !canPause(job);
      actions.append(pause);
    }
    const stop = button("Cancel", () => cancelActive(job), "quiet danger");
    stop.disabled = job.stopping;
    actions.append(stop);
  }
  const retry = recentOutput.get(job.key);
  if (retry?.request && ["Failed", "Canceled"].includes(job.status) && retry.resumable) {
    actions.append(button("Retry", () => {
      const next = makeJob(retry.label, retry.request, retry.destination, true, true);
      next.targets = retry.targets;
      queue.push(next);
      selectedLog = next;
      renderJobs();
      view("queue");
      pump();
    }));
  }
  if (job.destination && job.status === "Completed") {
    actions.append(button("Open folder", () => openDestination(job.destination), "quiet"));
  }
  row.append(actions);
  return row;
}

function renderJobs() {
  $("queue-count").textContent = queue.length;
  $("nav-count").textContent = queue.length;
  $("queue-empty").hidden = queue.length > 0;
  $("nav-count").hidden = queue.length === 0;
  $("queue-placeholder").hidden = queue.length > 0;
  $("mini-jobs").hidden = queue.length === 0;
  $("start-queue").disabled = !queue.some(job => job.status === "Queued");
  $("hold-queue").hidden = !queueEnabled;
  $("queue-jobs").replaceChildren(...queue.map(job => displayJob(job)));
  $("mini-jobs").replaceChildren(...queue.slice(0, 3).map(job => displayJob(job, true)));
  const matches = history.filter(job => !value("history-filter") || job.status === value("history-filter"));
  $("history-placeholder").hidden = matches.length > 0;
  $("history-placeholder").textContent = history.length ? "No runs match this status." : "Finished runs will appear here.";
  $("clear-history").disabled = history.length === 0;
  $("history-jobs").replaceChildren(...matches.map(job => displayJob(job)));
  renderMetrics();
}

function updateJobRows(job) {
  for (const row of document.querySelectorAll(`[data-job="${job.key}"]`)) {
    row.querySelector(".job-title").textContent = job.title ?? job.label;
    row.querySelector(".job-status").textContent = statusText(job);
    const bar = row.querySelector("progress");
    const pause = row.querySelector("[data-pause]");
    if (pause) pause.disabled = !canPause(job);
    if (bar) {
      bar.hidden = job.progress === null;
      if (job.progress !== null) bar.value = job.progress;
    }
  }
}

function renderLog() {
  if (currentView !== "queue") return;
  $("log-section").hidden = !selectedLog;
  if (!selectedLog) return;
  const log = $("job-log");
  const nearEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
  $("log-title").textContent = `Job output · ${selectedLog.status}`;
  $("job-folder").hidden = !selectedLog.destination;
  $("detail-stage").textContent = selectedLog.status === "Running" ? selectedLog.phase ?? "Starting" : selectedLog.status;
  $("detail-bytes").textContent = selectedLog.total === null ? size(selectedLog.bytes)
    : `${size(selectedLog.bytes)} / ${selectedLog.estimated ? "≈ " : ""}${size(selectedLog.total)}`;
  $("detail-speed").textContent = size(selectedLog.speed, "/s");
  $("detail-eta").textContent = duration(selectedLog.eta);
  $("detail-processing").textContent = processSpeed(selectedLog.processing);
  $("detail-elapsed").textContent = selectedLog.started ? duration(((selectedLog.ended ?? Date.now()) - selectedLog.started) / 1000) : "—";
  $("log-progress").hidden = selectedLog.progress === null;
  if (selectedLog.progress !== null) $("log-progress").value = selectedLog.progress;
  const output = selectedLog.lines.join("\n") || (selectedLog.ended ? "No output was produced." : "Waiting for output…");
  if (log.textContent !== output) {
    log.textContent = output;
    if (nearEnd) log.scrollTop = log.scrollHeight;
  }
}

function makeJob(label, request, destination, ready, resumable) {
  return {
    key: crypto.randomUUID(), label, status: "Queued", ready, request, destination, resumable,
    lines: [], progress: null, bytes: null, total: null, speed: null, eta: null,
    processing: null, cursor: 0, id: null, stopping: false, transfers: new Map(), targets: [],
  };
}

function enqueue(kind) {
  try {
    const composed = draft();
    const args = buildArgs(composed, kind === "inspect");
    if (composed.exact && !args.length) throw new Error("Enter at least one raw argument.");
    if (!composed.exact && !composed.sources.length && !options.length && !parseTokens(composed.raw).length) {
      $("sources").focus();
      throw new Error("Add a source or a yt-dlp option that can run by itself.");
    }
    if (kind === "inspect" && !composed.sources.length) throw new Error("Add a source to list its formats.");
    const request = {
      args,
      executable: settings.executable || null,
      directory: trimmed("working-directory") || null,
      stdin: value("stdin-input") || null,
      stdoutFile: trimmed("stdout-file") || null,
      monitor: kind !== "inspect" && !composed.exact && composed.sources.length > 0,
    };
    const resumable = request.monitor && !request.stdin && !request.stdoutFile && !options.length && !parseTokens(composed.raw).length;
    const heading = kind === "inspect" ? "List formats" : composed.exact ? "Exact command" : "Download";
    const job = makeJob(heading, request, composed.exact ? request.directory : composed.destination, kind !== "queue", resumable);
    if (resumable) job.targets = composed.sources.map(source => targetKey(composed.destination, source));
    if (!composed.exact) {
      const sourceCount = composed.sources.length;
      if (sourceCount > 1) job.label += ` · ${sourceCount} sources`;
      else if (sourceCount === 1) {
        try {
          const source = new URL(composed.sources[0]);
          if (source.hostname) job.label += ` · ${source.hostname}`;
        } catch {
          // Search expressions and shorthand sources can contain private query text.
        }
      }
    }
    if (queue.some(item => JSON.stringify(item.request) === JSON.stringify(job.request))) {
      throw new Error("This job is already in the transfer queue.");
    }
    queue.push(job);
    if (settings.destination !== trimmed("destination")) {
      settings.destination = trimmed("destination");
      save("settings", settings);
    }
    message("form-message", kind === "queue" ? "Added to the queue." : "", true);
    renderJobs();
    if (kind !== "queue") {
      selectedLog = job;
      view("queue");
    }
    pump();
  } catch (error) {
    message("form-message", error.message);
  }
}

function parallelLimit() {
  return Number(settings.parallel) || 1;
}

function targetKey(directory, source) {
  let normalized = source;
  try {
    const url = new URL(source);
    url.hash = "";
    normalized = url.href;
  } catch {
    // yt-dlp search expressions use their original form.
  }
  return JSON.stringify([directory.toLowerCase().replaceAll("/", "\\"), normalized]);
}

function canPause(job) {
  return !job.stopping && ["Starting", "Downloading"].includes(job.phase);
}

function pump() {
  while (active.size < parallelLimit()) {
    const runningTargets = new Set([...active].flatMap(job => job.targets));
    const next = queue.find(item => item.status === "Queued" && (item.ready || queueEnabled)
      && !item.targets.some(target => runningTargets.has(target)));
    if (!next) {
      if (queueEnabled && !queue.some(item => item.status === "Queued")) {
        queueEnabled = false;
        renderJobs();
      }
      return;
    }
    startJob(next);
  }
}

async function startJob(job) {
  active.add(job);
  if (selectedLog === null || !queue.includes(selectedLog)) selectedLog = job;
  job.status = "Running";
  job.phase = "Starting";
  job.started = Date.now();
  job.ended = null;
  renderJobs();
  renderLog();
  try {
    job.id = await invoke("start_job", { request: job.request });
    if (job.stopping) await sendCancel(job);
    setTimeout(() => poll(job), 100);
  } catch (error) {
    finish(job, { code: null, canceled: false, error: String(error) });
  }
}

async function poll(job, failures = 0) {
  let snapshot;
  try {
    snapshot = await invoke("job_output", { id: job.id, after: job.cursor });
  } catch (error) {
    if (failures < 3) {
      setTimeout(() => poll(job, failures + 1), 450);
      return;
    }
    await sendCancel(job);
    job.lines.push(`[Downstream] ${error}`);
    finish(job, { code: null, canceled: false, error: "Could not read process output." });
    return;
  }
  job.cursor = snapshot.next;
  if (snapshot.dropped) job.lines.push(`[Downstream] ${snapshot.dropped} older output records were skipped.`);
  for (const record of snapshot.output) {
    const line = record.text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, "");
    const transfer = downloadUpdate(line);
    if (transfer) {
      job.phase = transfer.done ? "Finalizing" : "Downloading";
      job.progress = transfer.percent;
      job.speed = transfer.speed;
      job.eta = transfer.eta;
      job.lastRate = Date.now();
      if (transfer.structured) {
        job.title = transfer.title || job.title;
        job.mediaDuration = transfer.mediaDuration;
        job.transfers.set(transfer.transferId, transfer);
        Object.assign(job, transferTotals(job.transfers));
        continue;
      }
    }
    const stage = /^\[(Merger|ExtractAudio|VideoRemuxer|VideoConvertor|EmbedSubtitle)\]/u.exec(line);
    if (stage) {
      job.phase = stage[1] === "Merger" ? "Merging" : "Processing";
      job.speed = job.eta = job.progress = null;
    }
    job.lines.push(line);
  }
  if (snapshot.processing) {
    const signature = JSON.stringify(snapshot.processing);
    if (signature !== job.processingSignature) {
      job.processingSignature = signature;
      job.processing = snapshot.processing;
      job.phase = snapshot.processing.stage;
      job.speed = job.eta = null;
      job.progress = snapshot.processing.finished ? 100
        : job.mediaDuration && snapshot.processing.mediaSeconds !== null
          ? Math.min(100, snapshot.processing.mediaSeconds / job.mediaDuration * 100) : null;
    }
  }
  if (job.lines.length > 4096) job.lines.splice(0, job.lines.length - 4096);
  if (snapshot.exit) {
    finish(job, snapshot.exit);
  } else {
    updateJobRows(job);
    renderMetrics();
    if (selectedLog === job) renderLog();
    setTimeout(() => poll(job), 220);
  }
}

function finish(job, exit) {
  active.delete(job);
  if (job.id !== null) invoke("forget_job", { id: job.id }).catch(() => {});
  job.speed = job.eta = null;
  if (job.pauseRequested && exit.canceled) {
    job.status = "Paused";
    job.ended = Date.now();
    job.id = null;
    job.cursor = 0;
    job.processingSignature = null;
    job.ready = false;
    job.stopping = false;
    job.pauseRequested = false;
    job.lines.push("[Downstream] Paused. Resume will reuse partial files when supported.");
    renderJobs();
    renderLog();
    pump();
    return;
  }
  job.stopping = false;
  job.status = exit.canceled ? "Canceled" : exit.code === 0 ? "Completed" : "Failed";
  job.code = exit.code;
  job.ended = Date.now();
  if (exit.error) job.lines.push(`[Downstream] ${exit.error}`);
  if (job.status === "Completed" && job.progress !== null) job.progress = 100;
  queue.splice(queue.indexOf(job), 1);
  const entry = { key: job.key, label: job.title ?? job.label, status: job.status, code: job.code, ended: job.ended, destination: job.destination };
  history = [entry, ...history].slice(0, 60);
  recentOutput.set(job.key, job);
  if (recentOutput.size > 10) recentOutput.delete(recentOutput.keys().next().value);
  save("history", history);
  renderJobs();
  renderLog();
  pump();
}

async function sendCancel(job) {
  try {
    await invoke("cancel_job", { id: job.id });
  } catch (error) {
    job.stopping = false;
    job.pauseRequested = false;
    toast(String(error));
    renderJobs();
  }
}

function cancelActive(job, pause = false) {
  job.pauseRequested = pause;
  job.stopping = true;
  renderJobs();
  if (job.id !== null) sendCancel(job);
}

function processSpeed(processing) {
  return Number.isFinite(processing?.speed) ? `${processing.speed.toLocaleString(undefined, { maximumFractionDigits: 2 })}×` : "—";
}

function transferSpeed() {
  return [...active].reduce((total, job) => (
    job.phase === "Downloading" && Date.now() - job.lastRate < 3500 ? total + (job.speed ?? 0) : total
  ), 0);
}

function drawRate(canvas, samples, color) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(height * ratio);
  const context = canvas.getContext("2d");
  context.scale(ratio, ratio);
  const ceiling = Math.max(1024, ...samples);
  const first = width * (1 - samples.length / 36);
  context.beginPath();
  context.moveTo(0, height - 1);
  context.lineTo(first, height - 1);
  for (const [index, sample] of samples.entries()) {
    context.lineTo(first + (index + 1) * width / 36, height - 2 - (height - 4) * sample / ceiling);
  }
  context.strokeStyle = color;
  context.lineWidth = 1.25;
  context.stroke();
}

function renderMetrics() {
  if (currentView !== "queue") return;
  const processing = [...active].filter(job => job.processing && job.phase === job.processing.stage);
  const recent = processing[0]?.processing;
  $("metric-download").textContent = size(transferSpeed(), "/s");
  $("metric-upload").textContent = size(uploadSpeed, "/s");
  $("metric-processing").textContent = processSpeed(recent);
  $("processing-caption").textContent = processing.length > 1 ? `${processing.length} jobs processing`
    : recent ? `${recent.stage}${recent.outputBytes === null ? "" : ` · ${size(recent.outputBytes)} written`}` : "FFmpeg speed";
  $("metric-active").textContent = `${active.size} / ${parallelLimit()}`;
  $("metric-waiting").textContent = `${queue.filter(job => job.status === "Queued").length} queued`;
}

function drawRates() {
  drawRate($("chart-download"), rateHistory.download, "#69a5ff");
  drawRate($("chart-upload"), rateHistory.upload, "#49cfb8");
}

async function sampleRates() {
  try {
    const counters = await invoke("network_outbound");
    const now = performance.now();
    uploadSpeed = outboundRate(lastOutbound?.counters, counters, (now - (lastOutbound?.time ?? now)) / 1000);
    lastOutbound = { counters, time: now };
  } catch {
    uploadSpeed = null;
    lastOutbound = null;
  }
  for (const [key, rate] of [["download", transferSpeed()], ["upload", uploadSpeed ?? 0]]) {
    rateHistory[key].push(rate);
    if (rateHistory[key].length > 36) rateHistory[key].shift();
  }
  renderMetrics();
  if (currentView === "queue") {
    drawRates();
    renderLog();
  }
  setTimeout(sampleRates, 1000);
}

function openDestination(directory) {
  if (!directory) return toast("Choose an output folder first.");
  invoke("open_folder", { directory }).catch(error => toast(String(error)));
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied to clipboard.");
  } catch {
    toast("Clipboard unavailable. Select the text to copy it manually.");
  }
}

for (const control of modeButtons) {
  control.addEventListener("click", () => { mode = control.dataset.mode; syncDraft(); });
}
$("download-form").addEventListener("input", syncDraft);
$("download-form").addEventListener("submit", event => { event.preventDefault(); enqueue("run"); });
$("add-to-queue").addEventListener("click", () => enqueue("queue"));
$("inspect-formats").addEventListener("click", () => enqueue("inspect"));
$("start-queue").addEventListener("click", () => { queueEnabled = true; renderJobs(); pump(); });
$("hold-queue").addEventListener("click", () => { queueEnabled = false; renderJobs(); });
$("history-filter").addEventListener("change", renderJobs);
$("job-folder").addEventListener("click", () => openDestination(selectedLog?.destination));
$("copy-log").addEventListener("click", () => copy(selectedLog?.lines.join("\n") ?? ""));
$("clear-history").addEventListener("click", () => {
  history = [];
  recentOutput.clear();
  save("history", history);
  renderJobs();
});
$("browse-folder").addEventListener("click", async () => {
  try {
    const folder = await invoke("pick_folder", { directory: destination() || null });
    if (folder) $("destination").value = folder;
  } catch (error) { toast(String(error)); }
});
$("open-folder").addEventListener("click", () => openDestination(destination()));
$("paste-links").addEventListener("click", async () => {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (text) $("sources").value = [trimmed("sources"), text].filter(Boolean).join("\n");
    syncDraft();
  } catch { toast("Clipboard unavailable. Paste into the source field directly."); }
});
$("open-options").addEventListener("click", () => {
  optionsTab($("raw-mode").checked);
  $("options-dialog").showModal();
  if (!$("catalogue-pane").hidden) $("option-search").focus();
});
$("catalogue-tab").addEventListener("click", () => optionsTab(false));
$("raw-tab").addEventListener("click", () => optionsTab(true));
$("option-search").addEventListener("input", renderCatalogue);
$("option-category").addEventListener("change", renderCatalogue);
$("raw-mode").addEventListener("change", renderSelectedOptions);
document.querySelectorAll("[data-close]").forEach(control => {
  control.addEventListener("click", () => $(control.dataset.close).close());
});
$("show-command").addEventListener("click", () => {
  try {
    $("argument-preview").textContent = buildArgs(draft()).map(arg => JSON.stringify(arg)).join("\n");
    $("arguments-dialog").showModal();
  } catch (error) { message("form-message", error.message); }
});
$("copy-arguments").addEventListener("click", () => copy($("argument-preview").textContent));
$("edit-exact").addEventListener("click", () => {
  $("raw-mode").checked = true;
  $("raw-args").value = $("argument-preview").textContent;
  $("arguments-dialog").close();
  renderSelectedOptions();
  optionsTab(true);
  $("options-dialog").showModal();
  $("raw-args").focus();
});
$("refresh-engine").addEventListener("click", refreshEngine);
$("open-yt-dlp").addEventListener("click", () => {
  invoke("open_yt_dlp_project").catch(error => toast(String(error)));
});
$("save-settings").addEventListener("click", () => {
  settings = {
    ...settings,
    executable: trimmed("executable-path"),
    enableRuntime: $("enable-runtime").checked,
    ignoreConfig: $("ignore-config").checked,
    parallel: value("parallel-jobs"),
  };
  save("settings", settings);
  refreshEngine();
  renderJobs();
  pump();
});
$("executable-path").value = settings.executable;
$("enable-runtime").checked = settings.enableRuntime;
$("ignore-config").checked = settings.ignoreConfig;
$("destination").value = settings.destination;
$("parallel-jobs").value = settings.parallel ?? "1";
window.addEventListener("resize", drawRates);

view(location.hash.slice(1));
syncDraft();
renderJobs();
refreshEngine();
sampleRates();
