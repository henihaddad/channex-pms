import { getTranslations } from "next-intl/server";
import { CopyButton } from "@/components/copy-button";
import { QrCode } from "@/components/qr-code";
import { AnchorButton, Button } from "@/components/ui";
import type { Share } from "@/server/cleaning";

/**
 * The ways to hand somebody their link. WhatsApp and SMS open with the words written, in the
 * language of whoever reads them; an SMS is only offered where one can be sent, on a telephone.
 */
export async function ShareLink({ share, strong }: { share: Share; strong: boolean }) {
  const t = await getTranslations("cleaners.send");
  const words = encodeURIComponent(share.text);
  return (
    <>
      {share.phone ? (
        <>
          <AnchorButton
            href={`https://wa.me/${share.phone}?text=${words}`}
            target="_blank"
            rel="noreferrer"
            size="sm"
            variant={strong ? "primary" : "secondary"}
            data-testid="send-whatsapp"
          >
            WhatsApp
          </AnchorButton>
          <AnchorButton
            href={`sms:+${share.phone}?&body=${words}`}
            size="sm"
            className="hidden pointer-coarse:inline-flex"
            data-testid="send-sms"
          >
            SMS
          </AnchorButton>
        </>
      ) : null}
      <CopyButton
        value={share.url}
        label={t("copy")}
        copied={t("copied")}
        testId="copy-cleaner-link"
      />
    </>
  );
}

/** For somebody who stands beside you: their camera opens the page, with nothing to type. */
export async function LinkCode({ id, name, url }: { id: string; name: string; url: string }) {
  const t = await getTranslations("cleaners.send");
  const box = `code-${id}`;
  return (
    <>
      <Button size="sm" variant="secondary" popoverTarget={box} data-testid="show-code">
        {t("code")}
      </Button>
      <div
        id={box}
        popover="auto"
        className="m-auto w-80 max-w-[calc(100vw-2rem)] rounded-card border border-border bg-surface p-6 text-center shadow-float backdrop:bg-black/40"
        data-testid="link-code"
      >
        <p className="text-lg font-bold">
          <bdi>{name}</bdi>
        </p>
        <p className="mt-1 text-sm leading-relaxed text-muted">{t("codeLine")}</p>
        <QrCode text={url} label={t("codeOf", { name })} className="mx-auto my-4 h-60 w-60" />
        <Button variant="secondary" popoverTarget={box} popoverTargetAction="hide">
          {t("close")}
        </Button>
      </div>
    </>
  );
}
