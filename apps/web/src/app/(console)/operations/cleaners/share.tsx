import { getTranslations } from "next-intl/server";
import { CopyButton } from "@/components/copy-button";
import { AnchorButton } from "@/components/ui";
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
