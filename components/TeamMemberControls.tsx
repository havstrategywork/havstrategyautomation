"use client";

import { useState } from "react";
import Select, { type Option } from "@/components/mui/Select";

type UserOption = { value: string; label: string };

const LOGIN_MODES: Option[] = [
  { value: "create", label: "Create a new login" },
  { value: "existing", label: "Link an existing login" },
  { value: "none", label: "Add without login (assign later)" },
];

const ASSIGN_MODES: Option[] = [
  { value: "create", label: "Create a new login" },
  { value: "existing", label: "Link an existing login" },
];

const ROLE_OPTIONS: Option[] = [
  { value: "team", label: "team (assigned forms only)" },
  { value: "outreach", label: "outreach" },
  { value: "mail", label: "mail" },
  { value: "social", label: "social" },
  { value: "admin", label: "admin" },
];

export function AddMemberForm({
  teamId,
  users,
  action,
}: {
  teamId: string;
  users: UserOption[];
  action: (formData: FormData) => void | Promise<void>;
}) {
  const [mode, setMode] = useState("create");
  const [role, setRole] = useState("team");
  const [existingUserId, setExistingUserId] = useState(users[0]?.value ?? "");

  return (
    <form action={action} className="form" style={{ borderTop: "1px solid var(--border)", paddingTop: "1rem", marginTop: ".5rem" }}>
      <input type="hidden" name="teamId" value={teamId} />
      <input type="hidden" name="loginMode" value={mode} />
      <div className="f2">
        <label>
          Member name
          <input name="memberName" required minLength={2} maxLength={80} placeholder="e.g. Riya Sharma" autoComplete="off" />
        </label>
        <Select
          label="Login assignment"
          value={mode}
          onChange={setMode}
          options={users.length ? LOGIN_MODES : LOGIN_MODES.filter((m) => typeof m !== "string" && m.value !== "existing")}
        />
      </div>

      {mode === "create" && (
        <div className="f2">
          <label>
            Username
            <input name="username" required minLength={3} maxLength={32} placeholder="riya.sharma" autoComplete="off" />
          </label>
          <label>
            Password
            <input name="password" type="password" required minLength={10} maxLength={200} placeholder="10+ characters" autoComplete="new-password" />
          </label>
          <label>
            Email (optional)
            <input name="email" type="email" placeholder="riya@havstrategy.com" autoComplete="off" />
          </label>
          <Select name="role" label="Dashboard role" value={role} onChange={setRole} options={ROLE_OPTIONS} />
        </div>
      )}

      {mode === "existing" && (
        <div className="f2">
          <Select
            name="userId"
            label="Existing dashboard login"
            value={existingUserId}
            onChange={setExistingUserId}
            options={users.length ? users : [{ value: "", label: "No existing users found" }]}
          />
        </div>
      )}

      <div>
        <button className="small-btn" disabled={mode === "existing" && !existingUserId}>Add member</button>
      </div>
    </form>
  );
}

export function AssignLoginControl({
  teamId,
  memberId,
  hasLogin,
  users,
  action,
}: {
  teamId: string;
  memberId: string;
  hasLogin: boolean;
  users: UserOption[];
  action: (formData: FormData) => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState(users.length ? "existing" : "create");
  const [role, setRole] = useState("team");
  const [existingUserId, setExistingUserId] = useState(users[0]?.value ?? "");

  if (!open) {
    return (
      <button type="button" className="ghost small-btn" onClick={() => setOpen(true)}>
        {hasLogin ? "Change login" : "Assign login"}
      </button>
    );
  }

  return (
    <form action={action} className="form" style={{ marginTop: ".55rem", padding: ".75rem", background: "var(--surface-2)", borderRadius: "var(--radius-sm)", border: "1px solid var(--border)" }}>
      <input type="hidden" name="teamId" value={teamId} />
      <input type="hidden" name="memberId" value={memberId} />
      <input type="hidden" name="loginMode" value={mode} />

      <Select
        label="Assign login"
        value={mode}
        onChange={setMode}
        options={users.length ? ASSIGN_MODES : ASSIGN_MODES.filter((m) => typeof m !== "string" && m.value !== "existing")}
      />

      {mode === "existing" && (
        <Select
          name="userId"
          label="Dashboard login"
          value={existingUserId}
          onChange={setExistingUserId}
          options={users}
        />
      )}

      {mode === "create" && (
        <>
          <label>
            Username
            <input name="username" required minLength={3} maxLength={32} placeholder="member.username" autoComplete="off" />
          </label>
          <label>
            Password
            <input name="password" type="password" required minLength={10} maxLength={200} placeholder="10+ characters" autoComplete="new-password" />
          </label>
          <label>
            Email (optional)
            <input name="email" type="email" placeholder="member@havstrategy.com" autoComplete="off" />
          </label>
          <Select name="role" label="Dashboard role" value={role} onChange={setRole} options={ROLE_OPTIONS} />
        </>
      )}

      <div className="row">
        <button className="small-btn" disabled={mode === "existing" && !existingUserId}>Save login</button>
        <button type="button" className="ghost small-btn" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
