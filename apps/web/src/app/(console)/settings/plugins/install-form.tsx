"use client";

import { useActionState } from "react";
import { Alert, Button, Field, FormStack, TextareaField } from "@/components/ui";
import { installPluginAction } from "./plugins.actions";

export function InstallForm({ labels }: { labels: Record<string, string> }) {
  const [state, action, pending] = useActionState(installPluginAction, {});
  return (
    <form action={action}>
      <FormStack>
        {state.error ? <Alert>{state.error}</Alert> : null}
        {state.secret ? (
          <Alert tone="success">
            <code data-testid="plugin-secret" className="wrap-anywhere">
              {labels.secret!.replace("{secret}", state.secret)}
            </code>
          </Alert>
        ) : null}
        <Field
          label={labels.endpoint!}
          name="endpointUrl"
          type="url"
          dir="ltr"
          placeholder="https://plugins.example/hook"
        />
        <TextareaField
          id="manifest"
          name="manifest"
          label={labels.manifest!}
          description={labels.manifestHint!}
          rows={4}
        />
        <div>
          <Button type="submit" disabled={pending} data-testid="install-plugin">
            {labels.install}
          </Button>
        </div>
      </FormStack>
    </form>
  );
}
