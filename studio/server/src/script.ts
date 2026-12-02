const TAG = /\[([a-zA-Z][a-zA-Z0-9_-]*(?::[^\[\]]+)?)\]/g;
const SUPPORTED = new Set(["pause", "slow", "fast"]);

export function sanitizeScript(input: string): { script: string; removed: string[] } {
  const removed: string[] = [];
  const script = input
    .replace(TAG, (match, raw: string) => {
      const tag = raw.trim().toLowerCase();
      const name = tag.split(":")[0].trim();
      if (SUPPORTED.has(name)) return match;
      removed.push(tag);
      return "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { script, removed: [...new Set(removed)] };
}

export function tagNote(removed: string[]): string | null {
  return removed.length ? `Removed unsupported tags: ${removed.join(", ")}` : null;
}
