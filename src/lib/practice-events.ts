import { getApiBaseUrl, isApiConfigured } from "@/api/client";
import { isAnalyticsDisabled, recordAnalyticsProbe } from "@/lib/analytics-guard";

export type PracticeId = "kogda-govoryat-net" | "self-refusal";
export type PracticeEventName = "open" | "start" | "complete" | "consult_click";

const SESSION_KEY = "akhmedova.practice.session.v1";
const SENT_PREFIX = "akhmedova.practice.sent.v1.";

function sessionId(): string {
  if (typeof window === "undefined") return crypto.randomUUID();
  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY);
    if (existing && existing.length >= 8) return existing;
    const created = crypto.randomUUID();
    window.sessionStorage.setItem(SESSION_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

function sentKey(practiceId: PracticeId, event: PracticeEventName) {
  return `${SENT_PREFIX}${practiceId}.${event}`;
}

/** One anonymous funnel event per browser session (survives React remount). */
export async function trackPracticeEvent(
  practiceId: PracticeId,
  event: PracticeEventName,
): Promise<void> {
  if (typeof window === "undefined") return;
  recordAnalyticsProbe({ kind: "practice", name: `${practiceId}:${event}` });
  if (isAnalyticsDisabled()) return;
  if (!isApiConfigured()) return;

  try {
    if (window.sessionStorage.getItem(sentKey(practiceId, event)) === "1") return;
    window.sessionStorage.setItem(sentKey(practiceId, event), "1");
  } catch {
    /* continue; server still dedupes by clientEventId when possible */
  }

  const clientEventId = `${sessionId()}:${practiceId}:${event}`;
  try {
    await fetch(`${getApiBaseUrl()}/api/practice/event`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        event,
        practice: practiceId,
        clientEventId,
      }),
    });
  } catch {
    /* analytics must not block the practice */
  }
}
