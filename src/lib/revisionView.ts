export type VersionMessage = { id?: string; role: string; revisesMessageId?: string; supersededBy?: string };
export type RevisionVersion = { id: string; indices: number[] };
export type RevisionPager = { root: string; versions: RevisionVersion[]; selected: number };
export function revisionView(messages: VersionMessage[], selection: Record<string, string>) {
  const groups = new Map<string, RevisionVersion[]>();
  const roots = new Map<string, string>();
  let current: RevisionVersion | undefined;
  messages.forEach((message, index) => {
    if (message.role === "user") {
      const id = message.id ?? "legacy:" + index;
      const root = message.revisesMessageId
        ? (roots.get(message.revisesMessageId) ?? message.revisesMessageId)
        : id;
      roots.set(id, root);
      current = { id, indices: [index] };
      const versions = groups.get(root) ?? [];
      versions.push(current);
      groups.set(root, versions);
    } else if (current) current.indices.push(index);
  });
  const visible = new Set<number>();
  const pagers = new Map<number, RevisionPager>();
  for (const [root, versions] of groups) {
    const chosen = versions.findIndex((version) => version.id === selection[root]);
    const selected = chosen < 0 ? versions.length - 1 : chosen;
    const version = versions[selected];
    version.indices.forEach((index) => visible.add(index));
    if (versions.length > 1) pagers.set(version.indices[0], { root, versions, selected });
  }
  return { visible, pagers };
}
