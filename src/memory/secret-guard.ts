/**
 * Deterministic secret guard (spec FR-004 / SC-002). The learning reflector's prompt already says
 * "never secrets", but an instruction cannot guarantee it: any candidate fact matching these
 * patterns is dropped before it is stored. Conservative on purpose — losing one harmless learning
 * is far better than storing a credential. Pure function, no I/O.
 */

const SECRET_KEYWORDS =
  /\b(?:senhas?|passwords?|passwd|tokens?|api[_ -]?keys?|chaves? de api|secrets?|segredos?|credenciai?s|credencial|credentials?|bearer|private[ _-]keys?|chaves? privadas?)\b/iu;

const CREDENTIAL_SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, // GitHub tokens
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI / Anthropic style keys
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/, // Slack tokens
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/, // JWT
];

/** Long opaque tokens mixing letters and digits (API keys, hashes, passwords). */
function hasOpaqueToken(text: string): boolean {
  for (const token of text.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? []) {
    if (/[0-9]/.test(token) && /[A-Za-z]/.test(token)) {
      return true;
    }
  }
  return false;
}

export function looksLikeSecret(text: string): boolean {
  return (
    SECRET_KEYWORDS.test(text) ||
    CREDENTIAL_SHAPES.some((pattern) => pattern.test(text)) ||
    hasOpaqueToken(text)
  );
}
