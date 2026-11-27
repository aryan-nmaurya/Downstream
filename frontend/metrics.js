const units = ["B", "KiB", "MiB", "GiB", "TiB"];

export function size(bytes, suffix = "") {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${bytes.toFixed(index ? (bytes < 10 ? 2 : 1) : 0)} ${units[index]}${suffix}`;
}

export function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  seconds = Math.floor(seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  if (minutes) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function valid(number) {
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function downloadUpdate(line) {
  const prefix = "DS:download ";
  if (line.startsWith(prefix)) {
    const [progress, info] = line.slice(prefix.length).split("\t");
    try {
      const data = JSON.parse(progress);
      const metadata = JSON.parse(info);
      const bytes = valid(data.downloaded_bytes);
      const exact = valid(data.total_bytes);
      const total = exact ?? valid(data.total_bytes_estimate);
      const done = data.status === "finished";
      return {
        structured: true, bytes, total, estimated: exact === null && total !== null,
        speed: done ? null : valid(data.speed), eta: done ? null : valid(data.eta),
        percent: done ? 100 : bytes !== null && total ? Math.min(100, bytes / total * 100) : null,
        transferId: typeof data.filename === "string" ? data.filename : metadata?.id ?? "",
        title: typeof metadata?.title === "string" ? metadata.title : null,
        mediaDuration: valid(metadata?.duration), done,
      };
    } catch {
      return null;
    }
  }
  const basic = /^\[download\]\s+(\d+(?:\.\d+)?)%/u.exec(line);
  if (!basic) return null;
  const rate = /\bat\s+(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\/s/u.exec(line);
  const eta = /\bETA\s+(\d+(?::\d+){1,2})/u.exec(line);
  const speed = rate ? Number(rate[1]) * (rate[2] === "B" ? 1 : 1024 ** ("KMGT".indexOf(rate[2][0]) + 1)) : null;
  const seconds = eta ? eta[1].split(":").reduce((total, time) => total * 60 + Number(time), 0) : null;
  const percent = Math.min(100, Number(basic[1]));
  return { structured: false, percent, speed, eta: seconds, done: percent === 100 };
}

export function transferTotals(transfers) {
  let bytes = 0;
  let total = 0;
  let unknown = false;
  let estimated = false;
  for (const transfer of transfers.values()) {
    bytes += transfer.bytes ?? 0;
    total += transfer.total ?? 0;
    unknown ||= transfer.total === null;
    estimated ||= transfer.estimated;
  }
  return { bytes, total: unknown ? null : total, estimated };
}

export function outboundRate(previous, current, seconds) {
  if (!previous || !Number.isFinite(seconds) || seconds <= 0) return null;
  return Object.entries(current).reduce((bytes, [index, counter]) => (
    Object.hasOwn(previous, index) ? bytes + Math.max(0, counter - previous[index]) : bytes
  ), 0) / seconds;
}
