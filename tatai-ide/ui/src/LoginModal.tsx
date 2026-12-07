import { useState, type FormEvent } from "react";
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  updateProfile,
  sendPasswordResetEmail,
  type Auth,
} from "firebase/auth";
import config from "../config.json";

const ERRORS: Record<string, string> = {
  "auth/invalid-credential": "Wrong email or password",
  "auth/email-already-in-use": "Email already in use",
  "auth/weak-password": "Password must be at least 6 characters",
  "auth/invalid-email": "Invalid email address",
  "auth/user-not-found": "No account with that email",
  "auth/wrong-password": "Wrong password",
  "auth/too-many-requests": "Too many attempts. Try again later.",
  "auth/popup-closed-by-user": "",
  "auth/cancelled-popup-request": "",
  "auth/unauthorized-domain": "Auth domain not allowed — restart the app and try again",
  "auth/operation-not-allowed": "This sign-in method is disabled",
  "auth/network-request-failed": "Network error — check your connection",
};

function friendly(code: string) {
  return ERRORS[code] ?? (code ? `Auth error: ${code}` : "Something went wrong. Please try again.");
}

type Props = {
  auth: Auth;
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
};

export function LoginModal({ auth, open, onClose, onSuccess }: Props) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [resetSent, setResetSent] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [agreedToTerms, setAgreedToTerms] = useState(false);

  if (!open) return null;

  async function handleForgotPassword() {
    if (!email.trim()) {
      setError("Enter your email first, then click Forgot password");
      return;
    }
    setResetLoading(true);
    setError("");
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setResetSent(true);
    } catch (e: unknown) {
      setError(friendly((e as { code?: string }).code ?? ""));
    } finally {
      setResetLoading(false);
    }
  }

  async function handleGoogle() {
    setLoading(true);
    setError("");
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(auth, provider);
      onSuccess();
      onClose();
    } catch (e: unknown) {
      const code = (e as { code?: string }).code ?? "";
      const msg = friendly(code);
      if (msg) setError(msg);
    } finally {
      setLoading(false);
    }
  }

  async function handleEmail(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      setError("Fill in all fields");
      return;
    }
    if (mode === "signup" && !name.trim()) {
      setError("Enter your name");
      return;
    }
    if (mode === "signup" && !agreedToTerms) {
      setError("Please agree to the Terms of Service and Privacy Policy");
      return;
    }
    setLoading(true);
    setError("");
    try {
      if (mode === "signup") {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(cred.user, { displayName: name.trim() });
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
      onSuccess();
      onClose();
    } catch (err: unknown) {
      setError(friendly((err as { code?: string }).code ?? ""));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-backdrop" onClick={onClose}>
      <div className="login-modal" onClick={(e) => e.stopPropagation()}>
        <div className="login-header">
          <div className="login-brand">
            <img src="./icon.png" alt="" width={28} height={28} style={{ borderRadius: 8 }} />
            <span>Sign in to tatAI</span>
          </div>
          <button type="button" className="login-x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="login-body">
          <button type="button" className="login-google" onClick={() => void handleGoogle()} disabled={loading}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
            </svg>
            Continue with Google
          </button>

          <div className="login-or">
            <span />
            <em>or</em>
            <span />
          </div>

          <form onSubmit={(e) => void handleEmail(e)} className="login-form">
            {mode === "signup" && (
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                autoComplete="name"
              />
            )}
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email address"
              autoComplete="email"
            />
            <div className="login-pw">
              <input
                type={showPw ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
              />
              <button type="button" className="login-eye" onClick={() => setShowPw((v) => !v)}>
                {showPw ? "Hide" : "Show"}
              </button>
            </div>

            {mode === "signin" && (
              <div className="login-forgot-row">
                <button type="button" onClick={() => void handleForgotPassword()} disabled={resetLoading}>
                  {resetLoading ? "Sending…" : "Forgot password?"}
                </button>
              </div>
            )}

            {resetSent && <p className="login-ok">Reset link sent! Check your email.</p>}
            {error && <p className="login-err">{error}</p>}

            {mode === "signup" && (
              <label className="login-terms">
                <input
                  type="checkbox"
                  checked={agreedToTerms}
                  onChange={(e) => setAgreedToTerms(e.target.checked)}
                />
                <span>
                  I agree to the{" "}
                  <a href={`${config.apiBase}/terms`} target="_blank" rel="noreferrer">Terms of Service</a>
                  {" "}and{" "}
                  <a href={`${config.apiBase}/privacy`} target="_blank" rel="noreferrer">Privacy Policy</a>
                </span>
              </label>
            )}

            <button type="submit" className="login-submit" disabled={loading}>
              {loading ? "Please wait…" : mode === "signin" ? "Sign In" : "Create Account"}
            </button>
          </form>

          <p className="login-switch">
            {mode === "signin" ? "No account? " : "Already have an account? "}
            <button
              type="button"
              onClick={() => {
                setMode((m) => (m === "signin" ? "signup" : "signin"));
                setError("");
                setResetSent(false);
                setAgreedToTerms(false);
              }}
            >
              {mode === "signin" ? "Sign up free" : "Sign in"}
            </button>
          </p>

          {mode === "signin" && (
            <p className="login-legal">
              By signing in, you agree to our{" "}
              <a href={`${config.apiBase}/terms`} target="_blank" rel="noreferrer">Terms of Service</a>
              {" "}and{" "}
              <a href={`${config.apiBase}/privacy`} target="_blank" rel="noreferrer">Privacy Policy</a>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
