import { getApiBaseUrl, isApiConfigured } from "@/api/client";
import { apiEndpoints } from "@/api/endpoints";
import type { LeadIntent, ContactChannel } from "@/content/types";

export type LeadPayload = {
  name: string;
  contact: string;
  intent: LeadIntent;
  contactChannel?: ContactChannel;
  message?: string;
  source: "site-form" | "paper-card" | "agent" | "practice-self-refusal";
  privacyConsent: true;
  createdAt: string;
  idempotencyKey?: string;
};

export type LeadResult = {
  ok: boolean;
  id?: string;
};

export interface LeadAdapter {
  id: string;
  send(lead: LeadPayload): Promise<LeadResult>;
}

class LocalLeadAdapter implements LeadAdapter {
  id = "local";
  private storageKey = "akhmedova.leads";

  async send(lead: LeadPayload): Promise<LeadResult> {
    if (!import.meta.env.DEV || typeof window === "undefined") {
      return { ok: false };
    }
    const existing = this.read();
    existing.push(lead);
    window.localStorage.setItem(this.storageKey, JSON.stringify(existing));
    return { ok: true, id: lead.idempotencyKey };
  }

  read(): LeadPayload[] {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem(this.storageKey);
      return raw ? (JSON.parse(raw) as LeadPayload[]) : [];
    } catch {
      return [];
    }
  }
}

/** Client ceiling so the submit button cannot stay disabled on a hung network. */
const LEAD_FETCH_TIMEOUT_MS = 15_000;
const IDEM_PREFIX = "akhmedova.idem.v1.";

function fingerprintLead(
  input: Omit<LeadPayload, "createdAt" | "privacyConsent" | "idempotencyKey">,
): string {
  return [
    input.source,
    input.intent,
    input.name.trim().toLowerCase(),
    input.contact.trim().toLowerCase(),
    (input.message || "").trim(),
    input.contactChannel || "",
  ].join("\u0001");
}

/** Stable UUID for retries of the same form payload within the browser session. */
export function getOrCreateIdempotencyKey(
  input: Omit<LeadPayload, "createdAt" | "privacyConsent" | "idempotencyKey">,
): string {
  if (typeof window === "undefined" || !window.sessionStorage) {
    return crypto.randomUUID();
  }
  const storageKey = IDEM_PREFIX + fingerprintLead(input);
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing.toLowerCase();
    const created = crypto.randomUUID();
    window.sessionStorage.setItem(storageKey, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

function clearIdempotencyKey(
  input: Omit<LeadPayload, "createdAt" | "privacyConsent" | "idempotencyKey">,
): void {
  if (typeof window === "undefined" || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(IDEM_PREFIX + fingerprintLead(input));
  } catch {
    /* ignore */
  }
}

class ApiLeadAdapter implements LeadAdapter {
  id = "api";

  async send(lead: LeadPayload): Promise<LeadResult> {
    if (!isApiConfigured()) {
      return { ok: false };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LEAD_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(`${getApiBaseUrl()}${apiEndpoints.leads}`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(lead),
        signal: controller.signal,
      });
      const data = (await response.json().catch(() => null)) as
        | (LeadResult & { id?: string })
        | null;
      return {
        ok: response.ok && data?.ok === true,
        id: typeof data?.id === "string" ? data.id : undefined,
      };
    } catch {
      return { ok: false };
    } finally {
      clearTimeout(timer);
    }
  }
}

const localAdapter = new LocalLeadAdapter();
const apiAdapter = new ApiLeadAdapter();

export async function submitLead(
  input: Omit<LeadPayload, "createdAt" | "privacyConsent" | "idempotencyKey"> & {
    privacyConsent?: boolean;
  },
): Promise<LeadResult> {
  if (input.privacyConsent !== true) {
    return { ok: false };
  }
  const idempotencyKey = getOrCreateIdempotencyKey(input);
  const lead: LeadPayload = {
    ...input,
    privacyConsent: true,
    createdAt: new Date().toISOString(),
    idempotencyKey,
  };

  const result =
    import.meta.env.DEV && !isApiConfigured()
      ? await localAdapter.send(lead)
      : await apiAdapter.send(lead);

  if (result.ok) {
    clearIdempotencyKey(input);
  }
  return result;
}
