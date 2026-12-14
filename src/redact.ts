/**
 * Safe secret redaction helpers to ensure raw credentials never appear in output.
 */

const PREFIX_PATTERNS = [
  "sk-proj-",
  "sk-ant-api03-",
  "sk-ant-",
  "github_pat_",
  "ghp_",
  "gho_",
  "AIza",
  "AKIA",
  "xoxb-",
  "xoxp-",
  "xoxa-",
  "xoxr-",
  "xoxs-",
  "sk-",
];

/**
 * Redacts a raw secret token, keeping at most a recognizable prefix and final 4 characters
 * when the secret is long enough, or returning "***" for short tokens.
 */
export function redactSecret(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 10) {
    return "***";
  }

  const matchedPrefix = PREFIX_PATTERNS.find((p) => trimmed.startsWith(p));
  const tail = trimmed.slice(-4);
  if (matchedPrefix && trimmed.length - matchedPrefix.length >= 8) {
    return `${matchedPrefix}***...${tail}`;
  }
  if (trimmed.length >= 16) {
    return `${trimmed.slice(0, 4)}***...${tail}`;
  }
  return `***...${tail}`;
}

/**
 * Redacts any sensitive value inside a surrounding line snippet.
 */
export function redactLineSnippet(
  line: string,
  secretMatch: string,
  maxLength = 120
): string {
  const redacted = redactSecret(secretMatch);
  const replaced = line.trim().split(secretMatch).join(redacted);
  if (replaced.length <= maxLength) {
    return replaced;
  }
  const idx = replaced.indexOf(redacted);
  if (idx === -1) {
    return `${replaced.slice(0, maxLength - 3)}...`;
  }
  const start = Math.max(0, idx - 32);
  const end = Math.min(replaced.length, start + maxLength - 6);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < replaced.length ? "..." : "";
  return `${prefix}${replaced.slice(start, end)}${suffix}`;
}
