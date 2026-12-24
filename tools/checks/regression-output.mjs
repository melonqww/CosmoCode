// Offline fixture logs are diagnostic artifacts, never a place for provider credentials.
export function regressionOutput(text) {
 return String(text)
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,})\b/g,'[REDACTED_TOKEN]')
  .replace(/((?:authorization|x-api-key|x-goog-api-key)\s*:\s*(?:Bearer\s+|Basic\s+)?)[^\s\r\n]+/gi,'$1[REDACTED]')
  .replace(/(["']?(?:apiKey|api_key|access_token|refresh_token|client_secret|password|authorization|x-api-key|x-goog-api-key)["']?\s*[:=]\s*)(["'])([^\r\n]*?)\2/gi,'$1$2[REDACTED]$2')
  .replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/gi,'$1[REDACTED]@');
}
