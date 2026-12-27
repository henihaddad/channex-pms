import type { StartLabels } from "./getting-started";

type T = { (key: string): string; raw(key: string): unknown };

/**
 * The programme's copy, read once on the server and handed to the client components. The two
 * messages with a number in them travel as they are: the component fills the number in.
 */
export function startLabels(t: T): StartLabels {
  return {
    title: t("title"),
    lead: t("lead"),
    progress: t.raw("progress") as string,
    minutes: t.raw("minutes") as string,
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
      template: t("template"),
      automation: t("automation"),
      crew: t("crew"),
    },
  };
}
