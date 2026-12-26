/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  ym?: (counterId: number, method: string, ...args: unknown[]) => void;
  __KSENIA_ANALYTICS_DISABLED?: boolean;
  __kseniaAnalyticsProbe?: Array<{
    kind: "goal" | "hit" | "practice";
    name: string;
    params?: Record<string, string | number | boolean>;
    at: string;
    disabled: boolean;
  }>;
}
