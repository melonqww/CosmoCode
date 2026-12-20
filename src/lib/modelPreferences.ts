export type ResponseTone = "neutral" | "friendly" | "concise" | "detailed";
export type ResponseEmoji = "default" | "less" | "none";
export type ResponseStyle = { tone?: ResponseTone; emoji?: ResponseEmoji };

export function formatResponseStylePrompt(style?: ResponseStyle): string {
  if (!style) return "";
  const rules: string[] = [];
  if (style.tone === "friendly") {
    rules.push(
      "Tone: communicate warmly, naturally, and in a friendly, supportive manner like an attentive teammate.",
    );
  } else if (style.tone === "concise") {
    rules.push(
      "Tone: be strictly concise and direct — skip greetings, filler, and pleasantries; provide only the essentials, short bullet points, or code.",
    );
  } else if (style.tone === "detailed") {
    rules.push(
      "Tone: provide thorough, well-structured, in-depth answers with clear explanations, reasoning, and examples.",
    );
  }
  if (style.emoji === "less") {
    rules.push(
      "Emoji: rarely use emoji (at most 1 per response, and only when genuinely helpful).",
    );
  } else if (style.emoji === "none") {
    rules.push(
      "Emoji: STRICTLY FORBIDDEN. Do not include any emoji, emoticons, or Unicode pictographs anywhere in your response.",
    );
  }
  if (!rules.length) return "";
  return "REQUIRED RESPONSE STYLE (follow in every message):\n- " + rules.join("\n- ");
}

