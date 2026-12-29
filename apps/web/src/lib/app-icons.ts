import type { Metadata } from "next";

/**
 * The icons of the console and of the phone page, which are apps on a Home Screen. A layout that
 * names one of its icons names them all: the browser tab's own would be gone.
 */
export const APP_ICONS = {
  icon: { url: "/icon.svg", type: "image/svg+xml", sizes: "any" },
  apple: "/icon-apple.png",
} satisfies Metadata["icons"];

/** What the manifests under `public/` say of every one of these apps, for one that is made on asking. */
export const APP_LOOKS = {
  scope: "/",
  display: "standalone",
  background_color: "#f4f5f4",
  theme_color: "#ffffff",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
} as const;
