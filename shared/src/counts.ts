export interface FileCounts {
  folders: number;
  core: number;
  config: number;
}

export function isConfigFile(path: string, configDir = ".obsidian"): boolean {
  return path.replaceAll("\\", "/").replace(/^\/+/, "").toLowerCase().startsWith(configDir.toLowerCase() + "/");
}

// Only nonempty content directories can be inferred from the synced paths.
export function countFiles(paths: Iterable<string>, configDir = ".obsidian"): FileCounts {
  const folders = new Set<string>();
  let core = 0, config = 0;
  for (const raw of paths) {
    const path = raw.replaceAll("\\", "/").replace(/^\/+/, "");
    if (isConfigFile(path, configDir)) {
      config++;
      continue;
    }
    core++;
    for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) {
      const parent = path.slice(0, i);
      if (folders.has(parent)) break;
      folders.add(parent);
    }
  }
  return { folders: folders.size, core, config };
}
