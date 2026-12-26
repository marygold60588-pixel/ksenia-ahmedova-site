const FLAG = "ksenia_tech_test";

function queryDisablesAnalytics(search: string) {
  const params = new URLSearchParams(search);
  return (
    params.get("analytics") === "0" ||
    params.get("metrika") === "0" ||
    params.get("tech_test") === "1"
  );
}

function hostIsLocal(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".local")
  );
}

/** Technical tests, local previews and automated browsers must not hit production counters. */
export function isAnalyticsDisabled() {
  if (typeof window === "undefined") return true;
  if (window.__KSENIA_ANALYTICS_DISABLED) return true;
  try {
    if (hostIsLocal(window.location.hostname)) return true;
    if (queryDisablesAnalytics(window.location.search)) return true;
    if (window.sessionStorage.getItem(FLAG) === "1") return true;
    if (window.localStorage.getItem(FLAG) === "1") return true;
    if (window.navigator.webdriver) return true;
  } catch {
    return true;
  }
  return false;
}

export function recordAnalyticsProbe(entry: {
  kind: "goal" | "hit" | "practice";
  name: string;
  params?: Record<string, string | number | boolean>;
}) {
  if (typeof window === "undefined") return;
  const probe = window.__kseniaAnalyticsProbe || [];
  probe.push({ ...entry, at: new Date().toISOString(), disabled: isAnalyticsDisabled() });
  window.__kseniaAnalyticsProbe = probe;
}
