"use client";

import { useActionState, useState } from "react";
import { inviteMember } from "./members.actions";
import { Alert, Button, Field, Select } from "@/components/ui";

/** Who, and which role: with what that role sees, because a name like "Coordinator" says little. */
export function InviteForm({
  roles,
  labels,
}: {
  roles: Array<{ value: string; label: string; hint: string }>;
  labels: { email: string; role: string; submit: string; pending: string };
}) {
  const [state, action, pending] = useActionState(inviteMember, {});
  const [role, setRole] = useState("property_manager");
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      {state.error ? <Alert className="w-full">{state.error}</Alert> : null}
      {state.sent ? (
        <Alert tone="success" className="w-full">
          {state.sent}
        </Alert>
      ) : null}
      <div className="min-w-64 flex-1">
        <Field
          id="email"
          label={labels.email}
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          required
        />
      </div>
      <div className="w-56">
        <Select label={labels.role} name="roleKey" value={role} onChange={setRole}>
          {roles.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
      </div>
      <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? labels.pending : labels.submit}
      </Button>
      <p className="w-full text-sm" aria-live="polite" data-testid="role-hint">
        {roles.find((r) => r.value === role)?.hint}
      </p>
    </form>
  );
}
