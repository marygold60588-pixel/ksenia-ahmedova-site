import { defineConfig, loadEnv } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  // Match the existing practice API, without exposing other environment variables.
  const apiBase = (env.VITE_API_URL ?? "").replace(/\/$/, "");
  let feedbackUrl = "";
  try {
    const parsed = new URL(apiBase);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) {
      feedbackUrl = `${apiBase}/api/practice/feedback`;
    }
  } catch { /* No configured API: feedback is disabled by the map. */ }
  return {
  base: "/",
  plugins: [react(), {
    name: "relationship-map-feedback-config",
    apply: "build",
    closeBundle() {
      const file = new URL("./dist/karta-scenariev-otnosheniy-2/index.html", import.meta.url);
      const html = readFileSync(file, "utf8");
      const marker = '<meta name="map-feedback-api" content="">';
      if (!html.includes(marker)) throw new Error("Missing relationship map feedback config marker");
      const safe = feedbackUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
      writeFileSync(file, html.replace(marker, `<meta name="map-feedback-api" content="${safe}">`));
    },
  }],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: true,
    port: 5173,
  },
  build: {
    outDir: "dist",
    assetsDir: "assets",
    sourcemap: false,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/three") || id.includes("@react-three")) {
            return "three";
          }
        },
      },
    },
  },
  };
});
