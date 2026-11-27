import assert from "node:assert/strict";
import test from "node:test";
import { buildArgs, parseHelp, parseTokens, splitSources } from "../frontend/arguments.js";

test("reads aliases, values, descriptions, and categories from yt-dlp help", () => {
  const help = [
    "  General Options:",
    "    -h, --help                      Print help and exit",
    "    --config-locations PATH         Read config from PATH",
    "                                    Use - for stdin",
    "  Post-Processing Options:",
    "    --exec [WHEN:]CMD               Execute a command",
    "    --replace-in-metadata FIELDS REGEX REPLACE",
    "                                    Replace metadata",
  ].join("\r\n");
  const [helpFlag, config, exec, replace] = parseHelp(help);
  assert.deepEqual(helpFlag.names, ["-h", "--help"]);
  assert.deepEqual(helpFlag.parameters, []);
  assert.deepEqual(config.parameters, ["PATH"]);
  assert.equal(config.description, "Read config from PATH Use - for stdin");
  assert.equal(exec.category, "Post-Processing Options");
  assert.deepEqual(exec.parameters, ["[WHEN:]CMD"]);
  assert.deepEqual(replace.parameters, ["FIELDS", "REGEX", "REPLACE"]);
});

test("raw arguments preserve exact tokens, spaces, and Windows path syntax", () => {
  const tokens = ["--print", "", "  spaces  ", "C:\\Media Folder\\", '"quoted"', "日本語"];
  const raw = tokens.map(token => JSON.stringify(token)).join("\n");
  assert.deepEqual(buildArgs({ exact: true, raw }), tokens);
  assert.deepEqual(parseTokens("C:\\Media Folder\\\n\n-a"), ["C:\\Media Folder\\", "-a"]);
  assert.throws(() => parseTokens('--print\n"unfinished'), /line 2/u);
});

test("guided downloads preserve flag order, repeats, values, and URL boundaries", () => {
  const draft = {
    raw: "--no-playlist\n--print\n%(title)s",
    mode: "video",
    quality: "1080",
    destination: "C:\\My Downloads",
    subtitles: "both",
    languages: "en.*,-live_chat",
    ignoreConfig: true,
    runtime: "node",
    sources: ["https://example.test/?a=1&b=2", "-literal-source"],
    options: [
      { flag: "--parse-metadata", values: ["title:%(artist)s"] },
      { flag: "--parse-metadata", values: ["uploader:%(album)s"] },
      { flag: "--replace-in-metadata", values: ["title", "old", "a new value"] },
    ],
  };
  assert.deepEqual(buildArgs(draft), [
    "--newline", "--ignore-config", "--js-runtimes", "node",
    "--paths", "C:\\My Downloads", "--format", "bv*[height<=1080]+ba/b[height<=1080]",
    "--write-subs", "--write-auto-subs", "--sub-langs", "en.*,-live_chat",
    "--parse-metadata=title:%(artist)s", "--parse-metadata=uploader:%(album)s",
    "--replace-in-metadata", "title", "old", "a new value",
    "--no-playlist", "--print", "%(title)s", "--",
    "https://example.test/?a=1&b=2", "-literal-source",
  ]);
  assert.deepEqual(splitSources(" https://example.test/a \r\n\r\nytsearch:one two "), [
    "https://example.test/a", "ytsearch:one two",
  ]);
});

test("format inspection skips the guided download and subtitle choices", () => {
  const draft = {
    raw: "",
    mode: "audio",
    audioFormat: "flac",
    subtitles: "embed",
    options: [],
    sources: ["https://example.test/media"],
  };
  assert.deepEqual(buildArgs(draft, true), [
    "--newline", "--list-formats", "--", "https://example.test/media",
  ]);
});
