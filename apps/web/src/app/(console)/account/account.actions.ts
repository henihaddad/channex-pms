"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { Id } from "@pms/core";
import {
  beginTwoStep,
  choosePassword,
  confirmTwoStep,
  renewRecoveryCodes,
  rename,
  signOutDevice,
  signOutElsewhere,
  switchOffTwoStep,
} from "@/server/account";
import { HttpProblem } from "@/server/errors";
import { publicAction } from "@/server/public";

/** What a form says afterwards; `field` is the one that a refusal is about. */
export interface Said {
  done?: number;
  error?: string;
  field?: "old" | "next" | "code";
}

export type TwoStepState =
  | { view: "off" | "on"; said?: Said }
  | { view: "scan"; secret: string; uri: string; said?: Said }
  | { view: "codes"; codes: string[] };

const WORDS = {
  "identity.name_missing": ["name"],
  "identity.weak_password": ["short", "next"],
  "identity.invalid_credentials": ["old", "old"],
  "identity.totp_invalid": ["code", "code"],
  "identity.locked": ["locked"],
} as const;

/** What was refused, in words; anything else is not a refusal and goes on to the error page. */
async function refused(e: unknown): Promise<Said> {
  if (!(e instanceof HttpProblem)) throw e;
  const t = await getTranslations("account.refused");
  const [key, field] = WORDS[e.code as keyof typeof WORDS] ?? ["again"];
  return { error: t(key), ...(field ? { field } : {}) };
}

const text = (fd: FormData, name: string) => String(fd.get(name) ?? "");

async function done(work: Promise<unknown>): Promise<Said> {
  try {
    await work;
  } catch (e) {
    return refused(e);
  }
  revalidatePath("/account");
  return { done: Date.now() };
}

export const renameAction = publicAction<[Said | null, FormData], Said>("own_account", (_, fd) =>
  done(rename(text(fd, "name"))),
);

export const passwordAction = publicAction<[Said | null, FormData], Said>("own_account", (_, fd) =>
  done(choosePassword(text(fd, "old"), text(fd, "next"))),
);

/** Each press of the card "Two-step sign-in": what it shows next. */
export const twoStepAction = publicAction<[TwoStepState, FormData], TwoStepState>(
  "own_account",
  async (now, fd) => {
    const code = text(fd, "code");
    try {
      switch (text(fd, "step")) {
        case "begin":
          return { view: "scan", ...(await beginTwoStep(text(fd, "old"))) };
        case "confirm":
          return { view: "codes", codes: await confirmTwoStep(code) };
        case "renew":
          return { view: "codes", codes: await renewRecoveryCodes(code) };
        case "off":
          await switchOffTwoStep(code);
          return { view: "off", said: { done: Date.now() } };
        case "kept":
          revalidatePath("/account");
          return { view: "on" };
        default:
          return { view: "off" };
      }
    } catch (e) {
      const said = await refused(e);
      return now.view === "codes" ? { view: "on", said } : { ...now, said };
    }
  },
);

export const signOutDeviceAction = publicAction<[FormData], void>("own_account", async (fd) => {
  const device = fd.get("device");
  if (Id.is(device)) await signOutDevice(device);
  revalidatePath("/account");
});

export const signOutElsewhereAction = publicAction<[], void>("own_account", async () => {
  await signOutElsewhere();
  revalidatePath("/account");
});
