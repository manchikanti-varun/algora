interface Draft { values: Record<string, string>; expiresAt: number }
const drafts = new Map<string, Draft>();
export function readAiDraft(key: string) {
  const draft = drafts.get(key);
  if (!draft || draft.expiresAt <= Date.now()) return {};
  return draft.values;
}
export function rememberAiDraft(key: string, values: Record<string, string>) {
  drafts.delete(key);
  const safe = Object.fromEntries(Object.entries(values).map(([field, value]) => [field, value
    .replace(/\b(?:gsk_|sk-|ghp_|AKIA|AIza)[\w-]{12,}\b/g, '[redacted credential]')
    .replace(/\bBearer\s+[^\s]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi, '[redacted credential]')
    .replace(/\b(?:password|secret|api[_ -]?key|token)\s*[:=]\s*["']?[^\s"';,]+/gi, '[redacted credential]')]));
  drafts.set(key, { values: safe, expiresAt: Date.now() + 3600000 });
  if (drafts.size > 12) drafts.delete(drafts.keys().next().value!);
}
export function clearAiDrafts() { drafts.clear(); pendingKeys.clear(); }
/**
 * The request key of an unfinished send, remembered with a fingerprint of what was sent. Retrying the same content reuses the key,
 * so the server can recognise a repeat and never charge twice. It survives closing and reopening the mentor.
 */
interface Pending { key: string; fingerprint: string; expiresAt: number }
const pendingKeys = new Map<string, Pending>();
export function readAiKey(draftKey: string, fingerprint: string) {
  const pending = pendingKeys.get(draftKey);
  return pending && pending.fingerprint === fingerprint && pending.expiresAt > Date.now() ? pending.key : null;
}
export function rememberAiKey(draftKey: string, fingerprint: string, key: string) {
  pendingKeys.set(draftKey, { key, fingerprint, expiresAt: Date.now() + 600_000 });
  if (pendingKeys.size > 12) pendingKeys.delete(pendingKeys.keys().next().value!);
}
export const forgetAiKey = (draftKey: string) => { pendingKeys.delete(draftKey); };
