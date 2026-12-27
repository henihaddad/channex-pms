"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  ASSISTANT_FEATURES,
  ASSISTANT_NOTE_MAX,
  ASSISTANT_TONES,
  type AssistantFeature,
  type AssistantModel,
  type AssistantProvider,
  type AssistantTone,
} from "@pms/core";
import type { AssistantConnection } from "@pms/db";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Chip,
  Description,
  Dialog,
  Input,
  Label,
  Segmented,
  Select,
  Textarea,
  useToast,
} from "@/components/ui";
import type { AssistantReply } from "@/server/assistant";
import {
  assistantModelsAction,
  checkAssistantAction,
  connectAssistantAction,
  disconnectAssistantAction,
  saveAssistantAction,
  tryAssistantAction,
} from "./assistant.actions";

interface Style {
  features: AssistantFeature[];
  tone: AssistantTone;
  instructions: string;
}

export function AssistantSettings({
  connection,
  shared,
  mayChange,
  connectedOn,
}: {
  connection: AssistantConnection | null;
  shared: boolean;
  mayChange: boolean;
  connectedOn: { day: string; used: string | null; failed: string | null } | null;
}) {
  const t = useTranslations("assistant");
  const [replacing, setReplacing] = useState(false);
  if (!mayChange && !connection)
    return (
      <Card>
        <p className="text-sm text-muted">{t("askAdmin")}</p>
      </Card>
    );
  if (!connection || replacing)
    return (
      <Connect
        shared={shared}
        before={connection}
        onDone={() => setReplacing(false)}
        onCancel={connection ? () => setReplacing(false) : null}
      />
    );
  return (
    <Connected
      key={`${connection.model}:${connection.acceptedAt}`}
      connection={connection}
      mayChange={mayChange}
      on={connectedOn!}
      onReplace={() => setReplacing(true)}
    />
  );
}

/** First the key, then everything else: nobody fills in a form for a key that does not work. */
function Connect({
  shared,
  before,
  onDone,
  onCancel,
}: {
  shared: boolean;
  before: AssistantConnection | null;
  onDone: () => void;
  onCancel: (() => void) | null;
}) {
  const t = useTranslations("assistant");
  const [provider, setProvider] = useState<AssistantProvider>(before?.provider ?? "claude");
  const [baseUrl, setBaseUrl] = useState(before?.baseUrl ?? "");
  const [key, setKey] = useState("");
  const [models, setModels] = useState<AssistantModel[] | null>(null);
  const [model, setModel] = useState("");
  const [style, setStyle] = useState<Style>({
    features: before?.features ?? [...ASSISTANT_FEATURES],
    tone: before?.tone ?? "friendly",
    instructions: before?.instructions ?? "",
  });
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const at = {
    provider,
    baseUrl: provider === "compatible" ? baseUrl : null,
    key: key.trim() || null,
  };
  const forget = () => {
    setModels(null);
    setError(null);
  };
  const check = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const r = await checkAssistantAction(at).catch(() => null);
      if (!r?.ok) {
        setError(t(`why.${r?.why ?? "failed"}`));
        return;
      }
      setModels(r.models);
      setModel(r.models.find((m) => m.id === before?.model)?.id ?? r.models[0]?.id ?? "");
    });
  };
  const connect = (e: FormEvent) => {
    e.preventDefault();
    if (!accepted) {
      setError(t("mustAccept"));
      return;
    }
    setError(null);
    start(async () => {
      const r = await connectAssistantAction({
        ...at,
        ...style,
        model,
        modelName: models?.find((m) => m.id === model)?.name ?? model,
        instructions: style.instructions.trim() || null,
        accepted: true,
      }).catch(() => null);
      if (r?.ok) onDone();
      else setError(t(`why.${r?.why ?? "failed"}`));
    });
  };
  return (
    <>
      <Card title={before ? t("replaceTitle") : t("connectTitle")}>
        <form onSubmit={check} className="flex flex-col gap-4">
          {shared ? null : (
            <Segmented
              label={t("where")}
              value={provider}
              onChange={(v) => {
                setProvider(v);
                forget();
              }}
              options={[
                { value: "claude", label: "Claude" },
                { value: "compatible", label: t("ownServer") },
              ]}
              testId="assistant-provider"
            />
          )}
          {provider === "compatible" ? (
            <Labelled label={t("address")} hint={t("addressHint")}>
              {(ids) => (
                <Input
                  {...ids}
                  value={baseUrl}
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    forget();
                  }}
                  placeholder="http://localhost:11434/v1"
                  inputMode="url"
                  dir="ltr"
                  required
                />
              )}
            </Labelled>
          ) : null}
          <Labelled
            label={provider === "claude" ? t("key") : t("keyOptional")}
            hint={
              provider === "claude"
                ? t.rich("keyHint", {
                    link: (c) => (
                      <a
                        href="https://platform.claude.com/settings/keys"
                        target="_blank"
                        rel="noreferrer"
                        className="underline"
                      >
                        {c}
                      </a>
                    ),
                  })
                : t("keyOptionalHint")
            }
          >
            {(ids) => (
              <Input
                {...ids}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  forget();
                }}
                dir="ltr"
                required={provider === "claude"}
                data-testid="assistant-key"
              />
            )}
          </Labelled>
          {error && models === null ? <Alert data-testid="assistant-error">{error}</Alert> : null}
          <div className="flex flex-wrap items-center gap-2">
            {models === null ? (
              <Button type="submit" disabled={pending} data-testid="assistant-check">
                {pending ? t("checking") : t("check")}
              </Button>
            ) : (
              <Chip color="success">{t("keyWorks", { n: models.length })}</Chip>
            )}
            {onCancel ? (
              <Button type="button" variant="ghost" onClick={onCancel}>
                {t("cancel")}
              </Button>
            ) : null}
          </div>
        </form>
      </Card>
      {models ? (
        <form onSubmit={connect} className="flex flex-col gap-6">
          <Card title={t("howTitle")}>
            <div className="flex flex-col gap-5">
              <Select
                label={t("model")}
                description={t("modelHint")}
                value={model}
                onChange={setModel}
                testId="assistant-model"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
              <StyleFields value={style} onChange={setStyle} />
            </div>
          </Card>
          <Sent provider={provider} />
          <Card>
            <div className="flex flex-col gap-4">
              <Checkbox
                checked={accepted}
                onChange={(on) => {
                  setAccepted(on);
                  setError(null);
                }}
                className="items-start text-sm"
                testId="assistant-accept"
              >
                {provider === "claude" ? t("accept") : t("acceptOwn")}
              </Checkbox>
              {error ? <Alert data-testid="assistant-error">{error}</Alert> : null}
              <Button
                type="submit"
                disabled={pending}
                className="self-start"
                data-testid="assistant-connect"
              >
                {pending ? t("connecting") : t("connect")}
              </Button>
            </div>
          </Card>
        </form>
      ) : (
        <Sent provider={provider} />
      )}
    </>
  );
}

function Connected({
  connection: c,
  mayChange,
  on,
  onReplace,
}: {
  connection: AssistantConnection;
  mayChange: boolean;
  on: { day: string; used: string | null; failed: string | null };
  onReplace: () => void;
}) {
  const t = useTranslations("assistant");
  const [toast, show] = useToast();
  const [models, setModels] = useState<AssistantModel[]>([{ id: c.model, name: c.modelName }]);
  const [model, setModel] = useState(c.model);
  const [style, setStyle] = useState<Style>({
    features: c.features,
    tone: c.tone,
    instructions: c.instructions ?? "",
  });
  const [sample, setSample] = useState<AssistantReply | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [saving, startSave] = useTransition();
  const [trying, startTry] = useTransition();
  const [listing, startList] = useTransition();
  const save = (e: FormEvent) => {
    e.preventDefault();
    startSave(async () => {
      try {
        await saveAssistantAction({
          model,
          modelName: models.find((m) => m.id === model)?.name ?? model,
          ...style,
          instructions: style.instructions.trim() || null,
        });
        show({ text: t("saved") });
      } catch {
        show({ text: t("why.failed"), error: true });
      }
    });
  };
  const list = () =>
    startList(async () => {
      const r = await assistantModelsAction().catch(() => null);
      if (r?.ok) setModels(r.models);
      else show({ text: t(`why.${r?.why ?? "failed"}`), error: true });
    });
  return (
    <>
      {toast}
      <Card>
        <div className="flex flex-col gap-3" data-testid="assistant-connected">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Chip color={c.lastError ? "warning" : "success"}>
              {c.lastError ? t("trouble") : t("connected")}
            </Chip>
            <span className="text-sm font-semibold">{c.modelName}</span>
            {c.keyHint ? (
              <span className="text-xs text-muted">
                {t.rich("keyEnds", { end: c.keyHint, code: (x) => <code dir="ltr">{x}</code> })}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-muted">
            {t("acceptedBy", { name: c.acceptedBy ?? "", day: on.day })}{" "}
            {on.used ? t("lastUsed", { ago: on.used }) : t("notUsed")}
          </p>
          {c.lastError ? (
            <Alert tone="warning">
              {t("lastFailed", { ago: on.failed ?? "" })} {t(`why.${c.lastError}`)}
            </Alert>
          ) : null}
          {mayChange ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={trying}
                onClick={() =>
                  startTry(async () => {
                    setSample(
                      await tryAssistantAction().catch(
                        () => ({ ok: false, why: "unreachable" }) as const,
                      ),
                    );
                  })
                }
                data-testid="assistant-try"
              >
                {trying ? t("trying") : t("try")}
              </Button>
              <Button type="button" size="sm" variant="secondary" onClick={onReplace}>
                {t("replace")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setLeaving(true)}>
                {t("disconnect")}
              </Button>
            </div>
          ) : null}
          {sample ? (
            <div
              className="flex flex-col gap-2 rounded-2xl bg-surface-secondary p-3.5 text-sm"
              data-testid="assistant-sample"
              role="status"
            >
              <p className="self-start rounded-2xl rounded-bl-sm border border-border bg-surface px-3 py-2">
                {t("sample.question")}
              </p>
              {sample.ok ? (
                <p className="self-end rounded-2xl rounded-br-sm bg-accent px-3 py-2 whitespace-pre-wrap text-white">
                  {sample.text}
                </p>
              ) : (
                <p className="text-danger">{t(`why.${sample.why}`)}</p>
              )}
              <p className="text-xs text-muted">{t("sampleNote")}</p>
            </div>
          ) : null}
        </div>
      </Card>
      <Card title={t("howTitle")}>
        <form onSubmit={save} className="flex flex-col gap-5">
          <fieldset disabled={!mayChange} className="contents">
            <div className="flex flex-wrap items-end gap-2">
              <Select
                label={t("model")}
                value={model}
                onChange={setModel}
                disabled={!mayChange || listing}
                className="min-w-56"
                testId="assistant-model"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
              {mayChange && models.length === 1 ? (
                <Button type="button" variant="ghost" size="sm" onClick={list} disabled={listing}>
                  {listing ? t("checking") : t("otherModels")}
                </Button>
              ) : null}
            </div>
            <StyleFields value={style} onChange={setStyle} />
            {mayChange ? (
              <Button type="submit" className="self-start" disabled={saving}>
                {saving ? t("saving") : t("save")}
              </Button>
            ) : null}
          </fieldset>
        </form>
      </Card>
      <Sent provider={c.provider} />
      <Dialog
        open={leaving}
        onClose={() => setLeaving(false)}
        title={t("disconnectTitle")}
        description={t("disconnectText")}
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setLeaving(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              data-testid="assistant-disconnect"
              onClick={() => {
                setLeaving(false);
                startSave(async () => {
                  await disconnectAssistantAction().catch(() =>
                    show({ text: t("why.failed"), error: true }),
                  );
                });
              }}
            >
              {t("disconnect")}
            </Button>
          </>
        }
      />
    </>
  );
}

function StyleFields({ value, onChange }: { value: Style; onChange: (s: Style) => void }) {
  const t = useTranslations("assistant");
  return (
    <>
      <fieldset className="flex flex-col gap-2.5">
        <legend className="mb-2 text-sm font-semibold">{t("mayDo")}</legend>
        {ASSISTANT_FEATURES.map((f) => (
          <Checkbox
            key={f}
            checked={value.features.includes(f)}
            onChange={(on) =>
              onChange({
                ...value,
                features: ASSISTANT_FEATURES.filter((x) =>
                  x === f ? on : value.features.includes(x),
                ),
              })
            }
            className="items-start text-sm"
            testId={`assistant-may-${f}`}
          >
            <span>
              <span className="font-semibold">{t(`features.${f}`)}</span>{" "}
              <span className="text-muted">{t(`featureHints.${f}`)}</span>
            </span>
          </Checkbox>
        ))}
      </fieldset>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold" aria-hidden="true">
          {t("tone")}
        </span>
        <Segmented
          label={t("tone")}
          value={value.tone}
          onChange={(tone) => onChange({ ...value, tone })}
          options={ASSISTANT_TONES.map((x) => ({ value: x, label: t(`tones.${x}`) }))}
          testId="assistant-tone"
        />
      </div>
      <Labelled label={t("instructions")} hint={t("instructionsHint")}>
        {(ids) => (
          <Textarea
            {...ids}
            placeholder={t("instructionsExample")}
            value={value.instructions}
            maxLength={ASSISTANT_NOTE_MAX}
            rows={3}
            dir={value.instructions === "" ? undefined : "auto"}
            onChange={(e) => onChange({ ...value, instructions: e.target.value })}
            data-testid="assistant-instructions"
          />
        )}
      </Labelled>
    </>
  );
}

/** Label, control and hint, tied together for a screen reader. */
function Labelled({
  label,
  hint,
  children,
}: {
  label: string;
  hint: ReactNode;
  children: (ids: { id: string; "aria-describedby": string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex w-full flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, "aria-describedby": `${id}-hint` })}
      <Description id={`${id}-hint`}>{hint}</Description>
    </div>
  );
}

/** What leaves and what never does, in the open, before and after somebody agrees to it. */
function Sent({ provider }: { provider: AssistantProvider }) {
  const t = useTranslations("assistant");
  const list = (title: string, items: readonly string[], mark: ReactNode) => (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="flex flex-col gap-1.5 text-sm text-muted">
        {items.map((i) => (
          <li key={i} className="flex gap-2">
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              {mark}
            </span>
            <span>{i}</span>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <Card title={provider === "claude" ? t("sentTitle") : t("sentTitleOwn")}>
      <div className="grid gap-5 md:grid-cols-2" data-testid="assistant-sent">
        {list(
          t("sentYes"),
          (["words", "stay", "guide", "typed"] as const).map((k) => t(`sent.${k}`)),
          "→",
        )}
        {list(
          t("sentNo"),
          (["who", "codes", "money", "others"] as const).map((k) => t(`kept.${k}`)),
          "✕",
        )}
      </div>
      <p className="mt-4 text-sm">{t("onlyOnPress")}</p>
    </Card>
  );
}
