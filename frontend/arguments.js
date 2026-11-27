export function parseHelp(help) {
  const options = [];
  let category = "General Options";
  let current = null;
  for (const line of help.split(/\r?\n/u)) {
    const heading = /^ {2}(\S.*):\s*$/u.exec(line);
    const option = /^ {4}(-\S.*)$/u.exec(line);
    if (heading) {
      category = heading[1];
      current = null;
    } else if (option) {
      const [syntax, ...description] = option[1].trimEnd().split(/ {2,}/u);
      const names = syntax.match(/(?:^|,\s*)(-{1,2}[\w-]+)/gu)?.map(name => name.replace(/^,\s*/u, ""));
      if (!names?.length) continue;
      const parameters = syntax.slice(syntax.lastIndexOf(names.at(-1)) + names.at(-1).length)
        .trim().split(/\s+/u).filter(Boolean);
      current = {
        category, syntax, names, flag: names.find(name => name.startsWith("--")) ?? names[0],
        parameters, description: description.join(" "),
      };
      options.push(current);
    } else if (current && /^ {8,}\S/u.test(line)) {
      current.description += ` ${line.trim()}`;
    }
  }
  return options;
}

export function splitSources(input) {
  return input.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
}

export function parseTokens(input) {
  return input.split(/\r?\n/u).flatMap((line, index) => {
    const token = line.trim();
    if (!token) return [];
    if (!token.startsWith('"')) return [token];
    try {
      const value = JSON.parse(token);
      if (typeof value === "string") return [value];
    } catch {
      // Include the argument line below so the user can edit it.
    }
    throw new Error(`Argument on line ${index + 1} must be a valid JSON string.`);
  });
}

export function buildArgs(draft, inspect = false) {
  const raw = parseTokens(draft.raw);
  if (draft.exact) return raw;

  const args = ["--newline"];
  if (draft.ignoreConfig) args.push("--ignore-config");
  if (draft.runtime) args.push("--js-runtimes", draft.runtime);
  if (draft.destination) args.push("--paths", draft.destination);
  if (draft.playlist) args.push(draft.playlist);

  if (inspect) {
    args.push("--list-formats");
  } else {
    if (draft.rateLimit) args.push("--limit-rate", draft.rateLimit);
    if (draft.mode === "video") {
      if (draft.quality) {
        const cap = `[height<=${draft.quality}]`;
        args.push("--format", `bv*${cap}+ba/b${cap}`);
      }
      if (draft.container) args.push("--merge-output-format", draft.container, "--remux-video", draft.container);
    } else if (draft.mode === "audio") {
      args.push("--extract-audio", "--format", "ba/b");
      if (draft.audioFormat) args.push("--audio-format", draft.audioFormat);
      if (draft.audioQuality) args.push("--audio-quality", draft.audioQuality);
    } else if (draft.format) {
      args.push("--format", draft.format);
    }

    if (["written", "both", "embed"].includes(draft.subtitles)) args.push("--write-subs");
    if (["automatic", "both"].includes(draft.subtitles)) args.push("--write-auto-subs");
    if (draft.subtitles === "embed") args.push("--embed-subs");
    if (draft.subtitles && draft.languages) args.push("--sub-langs", draft.languages);
  }

  for (const option of draft.options) {
    if (option.values.length === 1 && option.flag.startsWith("--")) {
      args.push(`${option.flag}=${option.values[0]}`);
    } else {
      args.push(option.flag, ...option.values);
    }
  }
  args.push(...raw);
  if (draft.sources.length) args.push("--", ...draft.sources);
  return args;
}
