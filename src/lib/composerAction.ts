/** Typed text, files and links always start a new request, even "continue". */
export function composerAction(options: {
  running: boolean;
  allowFollowUp?: boolean;
  text: string;
  files: number;
  links: number;
  last?: { role: string; supersededBy?: string; unloaded?: boolean; run?: { status: string } };
}): "stop" | "resume" | "send" {
  if (options.running) return options.allowFollowUp&&options.text.trim()?"send":"stop";
  if (options.text.trim() || options.files || options.links) return "send";
  const last = options.last;
  return last?.role === "assistant" &&
    !last.supersededBy &&
    !last.unloaded &&
    last.run?.status === "interrupted"
    ? "resume"
    : "send";
}
