import { useLayoutEffect, useRef } from "react";
import logoMuted from "../assets/logo-muted-128.png";

/**
 * The app's loading screen: the muted logo over a streaming bar. index.html shows the same markup (and holds
 * its styles, `.app-loader`) until the app first renders, so start-up reads as one screen throughout.
 */
export function PageLoader() {
  const ref = useRef<HTMLDivElement>(null);
  // The bar runs on the page's clock (time since navigation), like index.html's copy, so each stage carries
  // on the same sweep instead of starting it over. Before paint, so no frame shows it restarting.
  useLayoutEffect(() => {
    for (const a of ref.current?.getAnimations({ subtree: true }) ?? []) a.startTime = 0;
  }, []);
  return (
    <div ref={ref} className="app-loader" role="status" aria-label="Loading">
      <img src={logoMuted} alt="" width={107} height={128} />
      <div className="app-loader-bar" />
    </div>
  );
}
