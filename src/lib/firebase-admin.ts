import { getApps, initializeApp, cert } from "firebase-admin/app";

/** A real service-account key, not an empty value or the placeholder from .env.example. */
function serviceAccount() {
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL ?? "").trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n").trim();
  const looksReal =
    /^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(clientEmail) &&
    privateKey.includes("-----BEGIN PRIVATE KEY-----") &&
    privateKey.includes("-----END PRIVATE KEY-----");
  return looksReal ? { clientEmail, privateKey } : null;
}

/**
 * Start firebase-admin once.
 *
 * Checking a user's sign-in token needs only the project id (the signing keys
 * are public). The service account is needed for the admin features: listing
 * and deleting users, QR sign-in tokens and Firestore. So a missing or
 * placeholder key must not stop sign-in checks from working.
 */
export function initializeAdminApp() {
  if (getApps().length > 0) return;

  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error("NEXT_PUBLIC_FIREBASE_PROJECT_ID not set");

  const account = serviceAccount();
  if (account) {
    try {
      initializeApp({ credential: cert({ projectId, ...account }), projectId });
      return;
    } catch (e) {
      console.error("Firebase service account rejected; continuing with sign-in checks only:", e instanceof Error ? e.message : e);
    }
  } else if (process.env.FIREBASE_CLIENT_EMAIL || process.env.FIREBASE_PRIVATE_KEY) {
    console.warn("FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY are placeholders: sign-in checks work, admin features (user list, QR sign-in) do not.");
  }
  initializeApp({ projectId });
}
