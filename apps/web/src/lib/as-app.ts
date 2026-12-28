import type { Metadata, Viewport } from "next";

/** What a page needs in its head to be put on a Home Screen as an app (spec 09 §9.13). */
export const asApp = (manifest: string, title = "OTAbridge") =>
  ({
    manifest,
    appleWebApp: { capable: true, title, statusBarStyle: "default" },
    icons: { icon: "/icon.svg", apple: "/apple-touch-icon.png" },
  }) satisfies Metadata;

/** Down to the edges of the screen; the bars keep clear of them by themselves. */
export const APP_VIEWPORT: Viewport = { themeColor: "#ffffff", viewportFit: "cover" };
