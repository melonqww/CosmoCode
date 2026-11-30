import { useEffect, useState } from "react";
import { readPreference, writePreference } from "./workspaceStorage";
type Kind = "mcp" | "skill";
export type UpdateNotice = { id: string; version: string };
const available: Record<Kind, UpdateNotice[]> = { mcp: [], skill: [] };
const preference = "cosmocode.catalog-seen-updates.v1";
const changed = () => window.dispatchEvent(new Event("cosmocode-update-notices"));
export function setAvailableUpdates(kind: Kind, updates: UpdateNotice[]) {
  available[kind] = updates;
  changed();
}
export function unreadUpdates(kind: Kind) {
  const seen = readPreference<Record<string, string>>(preference, {});
  return available[kind].filter((item) => seen[kind + ":" + item.id] !== item.version);
}
export async function markUpdateSeen(kind: Kind, id: string) {
  const item = available[kind].find((item) => item.id === id);
  if (!item) return;
  const seen = readPreference<Record<string, string>>(preference, {});
  if (seen[kind + ":" + id] === item.version) return;
  const saved = writePreference(preference, { ...seen, [kind + ":" + id]: item.version });
  changed();
  await saved;
}
export function useCatalogNotices(kind: Kind) {
  const [, render] = useState(0);
  useEffect(() => {
    const update = () => render((value) => value + 1);
    window.addEventListener("cosmocode-update-notices", update);
    return () => window.removeEventListener("cosmocode-update-notices", update);
  }, []);
  return { updates: available[kind], unread: unreadUpdates(kind) };
}
