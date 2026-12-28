"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { CopyButton } from "@/components/copy-button";
import { QrCode } from "@/components/qr-code";
import { Alert, AnchorButton, Card, Chip, Field, FormStack, SubmitButton } from "@/components/ui";
import { twoStepAction, type Said, type TwoStepState } from "./account.actions";

/**
 * The second step, switched on in three: the key goes into an app, a code from it comes back, and the
 * recovery codes are kept. None of it counts before the code: a key that was scanned by nobody would
 * lock its owner out.
 */
export function TwoStep({
  on,
  left,
  asksPassword,
}: {
  on: boolean;
  left: number;
  asksPassword: boolean;
}) {
  const t = useTranslations("account.twoStep");
  const start: TwoStepState = { view: on ? "on" : "off" };
  const [state, action] = useActionState(twoStepAction, start);
  // the codes are shown once it is on
  const active = state.view === "on" || state.view === "codes";
  return (
    <Card
      title={t("title")}
      actions={
        <Chip size="sm" color={active ? "success" : "default"}>
          {t(active ? "on" : "off")}
        </Chip>
      }
    >
      {state.view === "scan" ? (
        <Scan {...state} action={action} />
      ) : state.view === "codes" ? (
        <Codes codes={state.codes} action={action} />
      ) : state.view === "on" ? (
        <On left={left} said={state.said} action={action} />
      ) : (
        <Off asksPassword={asksPassword} said={state.said} action={action} />
      )}
    </Card>
  );
}

type Act = (fd: FormData) => void;
const about = (said: Said | undefined, field: Said["field"]) =>
  said?.field === field ? said?.error : undefined;

/** What went wrong with none of the fields. */
function Refusal({ said }: { said: Said | undefined }) {
  return said?.error && !said.field ? <Alert>{said.error}</Alert> : null;
}

function Off({
  asksPassword,
  said,
  action,
}: {
  asksPassword: boolean;
  said: Said | undefined;
  action: Act;
}) {
  const t = useTranslations("account.twoStep");
  return (
    <form action={action} data-testid="two-step-off">
      <input type="hidden" name="step" value="begin" />
      <FormStack>
        {said?.done ? <Alert tone="success">{t("isOff")}</Alert> : null}
        <Refusal said={said} />
        <p className="text-sm leading-relaxed">{t("why")}</p>
        {asksPassword ? (
          <Field
            label={t("password")}
            name="old"
            id="two-step-password"
            type="password"
            autoComplete="current-password"
            error={about(said, "old")}
          />
        ) : null}
        <div>
          <SubmitButton testId="two-step-begin">{t("begin")}</SubmitButton>
        </div>
      </FormStack>
    </form>
  );
}

function Scan({
  secret,
  uri,
  said,
  action,
}: {
  secret: string;
  uri: string;
  said?: Said;
  action: Act;
}) {
  const t = useTranslations("account.twoStep");
  return (
    <form action={action} data-testid="two-step-scan">
      <FormStack>
        <ol className="flex list-decimal flex-col gap-5 ps-4 text-sm leading-relaxed marker:font-semibold">
          <li>
            <p>{t("scan")}</p>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <QrCode
                text={uri}
                label={t("qr")}
                className="h-40 w-40 shrink-0 rounded-control border border-border max-lg:hidden"
              />
              <div className="flex min-w-0 flex-col items-start gap-2">
                <AnchorButton href={uri} variant="secondary" className="lg:hidden">
                  {t("open")}
                </AnchorButton>
                <p className="text-muted">{t("type")}</p>
                <code
                  className="font-mono text-[13px] leading-relaxed font-semibold tracking-wide break-words"
                  dir="ltr"
                  data-testid="two-step-key"
                >
                  {secret.replace(/(.{4})(?=.)/g, "$1 ")}
                </code>
                <CopyButton value={secret} label={t("copyKey")} copied={t("copied")} />
              </div>
            </div>
          </li>
          <li>
            <Field
              label={t("firstCode")}
              name="code"
              autoComplete="one-time-code"
              inputMode="numeric"
              spellCheck={false}
              placeholder="123456"
              className="max-w-56"
              error={about(said, "code") ?? (said?.field ? undefined : said?.error)}
            />
          </li>
        </ol>
        <div className="flex flex-wrap gap-2">
          <SubmitButton name="step" value="confirm" testId="two-step-confirm">
            {t("confirm")}
          </SubmitButton>
          <SubmitButton name="step" value="cancel" variant="ghost" formNoValidate>
            {t("cancel")}
          </SubmitButton>
        </div>
      </FormStack>
    </form>
  );
}

/** Shown this once: whoever loses the phone without them is locked out. */
function Codes({ codes, action }: { codes: string[]; action: Act }) {
  const t = useTranslations("account.twoStep");
  const list = codes.join("\n");
  const file = `${t("fileTitle")}\n\n${list}\n`;
  return (
    <form action={action} data-testid="two-step-codes">
      <input type="hidden" name="step" value="kept" />
      <FormStack>
        <Alert tone="success" title={t("isOn")}>
          {t("keep")}
        </Alert>
        <ul
          className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-control border border-border bg-background px-4 py-3 font-mono text-[13px] sm:grid-cols-2"
          dir="ltr"
          data-testid="recovery-codes"
        >
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton value={list} label={t("copyCodes")} copied={t("copied")} />
          <AnchorButton
            href={`data:text/plain;charset=utf-8,${encodeURIComponent(file)}`}
            download="otabridge-recovery-codes.txt"
            variant="secondary"
            size="sm"
          >
            {t("save")}
          </AnchorButton>
        </div>
        <div>
          <SubmitButton testId="codes-kept">{t("kept")}</SubmitButton>
        </div>
      </FormStack>
    </form>
  );
}

/** On: new recovery codes, or off again. Either takes a code, which nobody at an open computer has. */
function On({ left, said, action }: { left: number; said: Said | undefined; action: Act }) {
  const t = useTranslations("account.twoStep");
  return (
    <form action={action} data-testid="two-step-on">
      <FormStack>
        <Refusal said={said} />
        <p className="text-sm leading-relaxed">{t("asked")}</p>
        <p
          className={`text-sm ${left < 3 ? "font-medium text-warning-soft-foreground" : "text-muted"}`}
        >
          {t("left", { n: left })}
        </p>
        <Field
          label={t("codeToChange")}
          name="code"
          id="two-step-code"
          autoComplete="off"
          spellCheck={false}
          className="max-w-96"
          error={about(said, "code")}
        />
        <div className="flex flex-wrap gap-2">
          <SubmitButton name="step" value="renew" variant="secondary" testId="two-step-renew">
            {t("renew")}
          </SubmitButton>
          <SubmitButton name="step" value="off" variant="ghost" testId="two-step-switch-off">
            {t("switchOff")}
          </SubmitButton>
        </div>
      </FormStack>
    </form>
  );
}
