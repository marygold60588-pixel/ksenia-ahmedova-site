import { isAnalyticsDisabled, recordAnalyticsProbe } from "@/lib/analytics-guard";

export const METRIKA_COUNTER_ID = 112330836;

export const metrikaGoals = {
  formSubmitSuccess: "form_submit_success",
  magnetLead: "leadmagnet_otkaz",
  magnetPageOpen: "magnet_page_open",
  magnetPracticeStart: "magnet_practice_start",
  magnetPracticeComplete: "magnet_practice_complete",
  articleToPractice: "article_to_practice",
  practiceConsultClickKogda: "practice_consult_click_kogda_govoryat_net",
  practiceConsultClickSelfRefusal: "practice_consult_click_self_refusal",
  giftClick: "gift_click",
  welcomeVideoStart: "welcome_video_start",
  welcomeVideoComplete: "welcome_video_complete",
} as const;

export type MetrikaGoal = (typeof metrikaGoals)[keyof typeof metrikaGoals];

export function reachGoal(
  target: MetrikaGoal | string,
  params?: Record<string, string | number | boolean>,
) {
  recordAnalyticsProbe({ kind: "goal", name: String(target), params });
  if (isAnalyticsDisabled()) return;
  if (params) {
    window.ym?.(METRIKA_COUNTER_ID, "reachGoal", target, params);
    return;
  }
  window.ym?.(METRIKA_COUNTER_ID, "reachGoal", target);
}

export function hit(url: string, options?: { title?: string; referer?: string }) {
  recordAnalyticsProbe({
    kind: "hit",
    name: url,
    params: options ? { title: options.title || "", referer: options.referer || "" } : undefined,
  });
  if (isAnalyticsDisabled()) return;
  window.ym?.(METRIKA_COUNTER_ID, "hit", url, options);
}
