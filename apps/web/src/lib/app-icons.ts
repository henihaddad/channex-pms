import type { Metadata } from "next";

/**
 * The icons of the console and of the phone page, which are apps on a Home Screen. A layout that
 * names one of its icons names them all: the browser tab's own would be gone.
 */
export const APP_ICONS = {
  icon: { url: "/icon.svg", type: "image/svg+xml", sizes: "any" },
  apple: "/icon-apple.png",
} satisfies Metadata["icons"];
