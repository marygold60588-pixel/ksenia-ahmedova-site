import { useLayoutEffect } from "react";

/** Remove prerendered SEO markup after React mounts to avoid duplicate visible content. */
export function useRemoveRouteSsr() {
  useLayoutEffect(() => {
    document.getElementById("route-ssr")?.remove();
    document.getElementById("library-ssr")?.remove();
  }, []);
}
