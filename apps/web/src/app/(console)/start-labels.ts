import type { StartLabels } from "./getting-started";

interface T {
  (key: string): string;
  raw: (key: string) => unknown;
}

/** The programme's copy, read once on the server and handed to the client components. */
export function startLabels(t: T): StartLabels {
  return {
    title: t("title"),
    lead: t("lead"),
    // the components put the figures in: read them as they are written
    progress: String(t.raw("progress")),
    minutes: String(t.raw("minutes")),
    locked: t("locked"),
    done: t("done"),
    waiting: t("waitingLive"),
    hide: t("hide"),
    show: t("show"),
    tracks: {
      connect: t("tracks.connect"),
      sell: t("tracks.sell"),
      automate: t("tracks.automate"),
    },
    steps: {
      provider: t("provider"),
      property: t("property"),
      live: t("live"),
      channel: t("channel"),
      rates: t("rates"),
      engine: t("engine"),
      owner: t("owner"),
      doors: t("doors"),
      template: t("template"),
      automation: t("automation"),
      crew: t("crew"),
    },
  };
}
