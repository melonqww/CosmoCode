import { openUrl } from "@tauri-apps/plugin-opener";

/**
 * Validates that a URL uses an allowed public web protocol (`http:` or `https:`)
 * and opens it in the user's default browser via Tauri opener.
 */
export async function openExternalUrl(rawUrl: string): Promise<boolean> {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  await openUrl(parsed.toString());
  return true;
}
