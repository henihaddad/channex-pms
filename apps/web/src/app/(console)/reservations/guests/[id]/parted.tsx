"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useChanges } from "@/components/changes";
import Link from "@/components/link";
import { Alert, Button } from "@/components/ui";
import { joinGuestsAction } from "../guests.actions";

/** Said once, on the page somebody lands on after stays have left it, with the way back. */
export function Parted({ here, theirs }: { here: string; theirs: string }) {
  const t = useTranslations("guests.split");
  const tp = useTranslations("perPlace");
  const router = useRouter();
  const { busy, change } = useChanges();
  return (
    <Alert tone="success" data-testid="guest-parted">
      <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>
          {t("done")}{" "}
          <Link href={`/reservations/guests/${theirs}`} className="font-semibold underline">
            {t("see")}
          </Link>
        </span>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() =>
            change(() => joinGuestsAction({ one: here, other: theirs }), tp("undone"), {
              done: () => router.replace(`/reservations/guests/${here}`, { scroll: false }),
            })
          }
          data-testid="undo-split"
        >
          {tp("undo")}
        </Button>
      </span>
    </Alert>
  );
}
