import { useEffect, useRef, useState } from "react";
import { updateProfile, type User } from "firebase/auth";
import config from "../config.json";

export type UserProfile = {
  plan?: "free" | "pro";
  messages_today?: number;
  messages_total?: number;
  last_reset?: string;
  /** When the current free window ends (ms since epoch), from the server. */
  resets_at?: number | null;
  email?: string;
  name?: string;
};

const FREE_LIMIT = 10;
const WINDOW_MS = 5 * 60 * 60 * 1000;

type Props = {
  open: boolean;
  user: User;
  profile: UserProfile | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onOpenExternal: (url: string) => void;
  onSignOut: () => void;
};

function formatReset(lastReset?: string) {
  if (!lastReset) return null;
  const resetAt = new Date(lastReset).getTime() + WINDOW_MS;
  const ms = resetAt - Date.now();
  if (ms <= 0) return "Resets soon";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (h > 0) return `Resets in ${h}h ${m}m`;
  return `Resets in ${m}m`;
}

export function AccountPanel({
  open,
  user,
  profile,
  onClose,
  onRefresh,
  onOpenExternal,
  onSignOut,
}: Props) {
  const [tab, setTab] = useState<"profile" | "usage">("usage");
  const [nameValue, setNameValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [photoURL, setPhotoURL] = useState<string | null>(user.photoURL);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setNameValue(user.displayName || profile?.name || "");
    setPhotoURL(user.photoURL);
    setError("");
    setOk("");
    setTab("usage");
    void onRefresh();
    // Refresh once when panel opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const isPro = profile?.plan === "pro";
  const used = profile?.messages_today ?? 0;
  const total = profile?.messages_total ?? 0;
  const pct = isPro ? 100 : Math.min(100, Math.round((used / FREE_LIMIT) * 100));
  const resetLabel = isPro ? null : formatReset(profile?.last_reset);

  async function saveName() {
    if (!nameValue.trim()) return;
    setSaving(true);
    setError("");
    setOk("");
    try {
      await updateProfile(user, { displayName: nameValue.trim() });
      const token = await user.getIdToken();
      await fetch(`${config.apiBase}/api/user`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          email: user.email ?? "",
          name: nameValue.trim(),
        }),
      });
      await onRefresh();
      setOk("Profile saved");
    } catch {
      setError("Could not save name. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function uploadAvatar(file: File) {
    setAvatarBusy(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const form = new FormData();
      form.append("avatar", file);
      const res = await fetch(`${config.apiBase}/api/user/avatar`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      if (!res.ok) throw new Error("upload failed");
      const data = (await res.json()) as { url?: string };
      const url = data.url?.startsWith("http")
        ? data.url
        : `${config.apiBase}${data.url || ""}`;
      await updateProfile(user, { photoURL: url });
      setPhotoURL(url);
      setOk("Photo updated");
      await onRefresh();
    } catch {
      setError("Could not upload photo.");
    } finally {
      setAvatarBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="account-panel" onClick={(e) => e.stopPropagation()}>
        <div className="account-panel-head">
          <div>
            <h2>Account</h2>
            <p>Profile, plan & usage — same as tatai.cloud</p>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
        </div>

        <div className="account-tabs">
          <button
            type="button"
            className={tab === "usage" ? "active" : ""}
            onClick={() => setTab("usage")}
          >
            Plan & Usage
          </button>
          <button
            type="button"
            className={tab === "profile" ? "active" : ""}
            onClick={() => setTab("profile")}
          >
            Edit profile
          </button>
        </div>

        {tab === "usage" ? (
          <div className="account-body">
            <div className="usage-card">
              <div className="usage-card-top">
                <span className={`plan-pill ${isPro ? "pro" : ""}`}>
                  {isPro ? "Pro" : "Free"}
                </span>
                <span className="muted">{user.email}</span>
              </div>

              <div className="usage-big">
                {isPro ? (
                  <>
                    <strong>Unlimited</strong>
                    <span>Agent messages on your Pro plan</span>
                  </>
                ) : (
                  <>
                    <strong>{used} / {FREE_LIMIT}</strong>
                    <span>Tasks used in this 5-hour window. One task is one message to the agent, however many steps it takes.</span>
                  </>
                )}
              </div>

              {!isPro && (
                <div className="usage-track lg">
                  <div className="usage-fill" style={{ width: `${pct}%` }} />
                </div>
              )}

              <div className="usage-meta">
                <div>
                  <span className="muted">Total messages</span>
                  <strong>{total}</strong>
                </div>
                <div>
                  <span className="muted">Mode</span>
                  <strong>OpenAI · tatAI Brain</strong>
                </div>
                {resetLabel && (
                  <div>
                    <span className="muted">Window</span>
                    <strong>{resetLabel}</strong>
                  </div>
                )}
              </div>

              <div className="account-actions">
                <button type="button" className="btn-ghost" onClick={() => void onRefresh()}>
                  Refresh usage
                </button>
                {!isPro && (
                  <button
                    type="button"
                    className="btn-sky"
                    onClick={() => onOpenExternal(`${config.apiBase}/upgrade`)}
                  >
                    Upgrade to Pro
                  </button>
                )}
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onOpenExternal(`${config.apiBase}/settings`)}
                >
                  Manage on web
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="account-body">
            <div className="profile-row">
              <button
                type="button"
                className="avatar-btn"
                disabled={avatarBusy}
                onClick={() => fileRef.current?.click()}
                title="Change photo"
              >
                {photoURL ? (
                  <img src={photoURL} alt="" />
                ) : (
                  <span>
                    {(user.displayName || user.email || "U").slice(0, 1).toUpperCase()}
                  </span>
                )}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadAvatar(f);
                }}
              />
              <div>
                <div className="profile-name">{user.displayName || "No display name"}</div>
                <div className="muted">{user.email}</div>
                <button
                  type="button"
                  className="linkish"
                  disabled={avatarBusy}
                  onClick={() => fileRef.current?.click()}
                >
                  {avatarBusy ? "Uploading…" : "Change photo"}
                </button>
              </div>
            </div>

            <label className="field-label">Display name</label>
            <input
              value={nameValue}
              onChange={(e) => setNameValue(e.target.value)}
              placeholder="Your name"
            />

            <div className="account-actions" style={{ marginTop: 14 }}>
              <button
                type="button"
                className="btn-sky"
                disabled={saving || !nameValue.trim()}
                onClick={() => void saveName()}
              >
                {saving ? "Saving…" : "Save profile"}
              </button>
              <button type="button" className="btn-reject" onClick={onSignOut}>
                Sign out
              </button>
            </div>
            {error && <p className="form-msg err">{error}</p>}
            {ok && <p className="form-msg ok">{ok}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export { FREE_LIMIT };
