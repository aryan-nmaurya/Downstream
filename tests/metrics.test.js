import assert from "node:assert/strict";
import test from "node:test";
import { downloadUpdate, duration, outboundRate, size, transferTotals } from "../frontend/metrics.js";

test("structured download metrics retain estimates without inventing unknown values", () => {
  const update = downloadUpdate('DS:download {"status":"downloading","downloaded_bytes":400,"total_bytes_estimate":1000,"speed":400,"eta":2}\t{"title":"Sample","duration":80}');
  assert.equal(update.percent, 40);
  assert.equal(update.estimated, true);
  assert.equal(update.speed, 400);
  assert.equal(update.eta, 2);
  assert.equal(update.mediaDuration, 80);
  assert.equal(downloadUpdate('DS:download {"status":"downloading"}\t{}').percent, null);
  assert.equal(downloadUpdate("DS:download invalid"), null);
});

test("regular yt-dlp progress still exposes speed and ETA in exact mode", () => {
  const update = downloadUpdate("[download] 42.0% of 3.00MiB at 1.50MiB/s ETA 01:05");
  assert.equal(update.percent, 42);
  assert.equal(update.speed, 1.5 * 1024 ** 2);
  assert.equal(update.eta, 65);
  assert.equal(duration(update.eta), "1m 5s");
  assert.equal(size(update.speed, "/s"), "1.50 MiB/s");
});

test("upload rates ignore newly connected interfaces and counters that reset", () => {
  assert.equal(outboundRate({ a: 100, b: 900, removed: 200 }, { a: 500, b: 10, new: 5000 }, 2), 200);
  assert.equal(outboundRate(null, { a: 100 }, 1), null);
});

test("transferred bytes include audio and video streams without counting repeated samples", () => {
  const streams = new Map([
    ["video", { bytes: 200, total: 200, estimated: false }],
    ["audio", { bytes: 60, total: 120, estimated: true }],
  ]);
  assert.deepEqual(transferTotals(streams), { bytes: 260, total: 320, estimated: true });
  streams.set("audio", { bytes: 80, total: null, estimated: false });
  assert.deepEqual(transferTotals(streams), { bytes: 280, total: null, estimated: false });
});
