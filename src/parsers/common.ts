import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

/**
 * Recursively finds files matching a suffix inside rootDir without following symlinks.
 */
export async function findFilesRecursive(
  rootDir: string,
  extension: string,
  ignoreDirs: ReadonlySet<string> = new Set(["node_modules", ".git"])
): Promise<string[]> {
  const results: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!ignoreDirs.has(entry.name)) {
          await walk(fullPath);
        }
      } else if (entry.isFile() && entry.name.endsWith(extension)) {
        results.push(fullPath);
      }
    }
  }

  await walk(rootDir);
  results.sort();
  return results;
}

/**
 * Streams a JSONL file line by line, calling onLine for each parsed JSON object
 * and returning the number of malformed JSON lines encountered.
 */
export async function streamJsonlFile(
  filePath: string,
  onRecord: (record: Record<string, unknown>) => void
): Promise<number> {
  let parseErrors = 0;
  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  try {
    for await (const rawLine of rl) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          onRecord(parsed as Record<string, unknown>);
        } else {
          parseErrors += 1;
        }
      } catch {
        parseErrors += 1;
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  return parseErrors;
}

export function asRecord(v: unknown): Record<string, unknown> | undefined {
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    return v as Record<string, unknown>;
  }
  return undefined;
}

export function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export function asNumber(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
