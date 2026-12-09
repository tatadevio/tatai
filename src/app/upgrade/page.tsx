"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState, useEffect } from "react";
import { Check, ArrowLeft, Crown, LogIn, Minus } from "lucide-react";
import { TataILogo } from "@/components/Logo";
import { useAuth } from "@/context/AuthContext";
import type { BillingPlan } from "@/components/PayPalBox";
import { MODELS, PLANS, windowLabel } from "@/lib/plans";

const PayPalBox = dynamic(() => import("@/components/PayPalBox"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-11 rounded-xl bg-white/[0.08] animate-pulse" />
  ),
});

// Every number here comes from the plan definitions the server enforces.
const FREE_MESSAGES = `${PLANS.free.messages!.limit} messages every ${windowLabel(PLANS.free.messages!.windowSec)}`;

const FREE_FEATURES = [
  FREE_MESSAGES,
  `${MODELS.brain.name}, the everyday model`,
  "File and image uploads, web browsing",
  `${PLANS.free.imagesPerDay} images a day`,
];

const PRO_FEATURES = [
  "Unlimited messages",
  `${MODELS.max.name}, for deeper reasoning`,
  `${PLANS.pro.imagesPerDay} images a day, in higher quality`,
  "Everything in Free",
];

/** Free and Pro side by side. `null` means not included. */
const COMPARE: [string, string | null, string | null][] = [
  ["Messages", `${PLANS.free.messages!.limit} every ${windowLabel(PLANS.free.messages!.windowSec)}`, "Unlimited*"],
  [MODELS.brain.name, "Included", "Included"],
  [`${MODELS.max.name} (deeper reasoning)`, null, "Included"],
  ["Images", `${PLANS.free.imagesPerDay} a day`, `${PLANS.pro.imagesPerDay} a day`],
  ["Image quality", "Standard", "Higher"],
  ["File and image uploads, web browsing", "Included", "Included"],
];

interface Account {
  plan?: "free" | "pro";
  pro_expires_at?: string;
  subscription_status?: "active" | "cancelled" | "suspended";
}

export default function UpgradePage() {
  const router = useRouter();
  const [success, setSuccess] = useState(false);
  const [billing, setBilling] = useState<BillingPlan>("yearly");
  // The limit popup passes the plan the user picked there.
  useEffect(() => {
    const picked = new URLSearchParams(window.location.search).get("plan");
    if (picked !== "monthly") return;
    const t = setTimeout(() => setBilling("monthly"), 0);
    return () => clearTimeout(t);
  }, []);
  const { user, loading, setShowLogin } = useAuth();

  // The signed-in user's plan, so Pro members see their status instead of a pay button.
  const [account, setAccount] = useState<Account | null>(null);
  const [cancelState, setCancelState] = useState<"idle" | "working" | "error">("idle");
  // true = auto-renewing subscription, false = one prepaid period, null = not known yet.
  const [renewing, setRenewing] = useState<boolean | null>(null);
  useEffect(() => {
    let stale = false;
    fetch("/api/paypal/config")
      .then((r) => r.json())
      .then((d) => { if (!stale) setRenewing(!!d?.subscriptions); })
      .catch(() => {});
    return () => { stale = true; };
  }, []);

  useEffect(() => {
    if (!user) return;
    let stale = false;
    user.getIdToken()
      .then((token) => fetch("/api/user", { headers: { Authorization: `Bearer ${token}` } }))
      .then((r) => r.json())
      .then((data) => { if (!stale) setAccount(data ?? null); })
      .catch(() => {});
    return () => { stale = true; };
  }, [user]);

  const isPro = !!user && account?.plan === "pro";
  const renews = isPro && account?.subscription_status === "active";
  const proUntil = isPro && account?.pro_expires_at
    ? new Date(account.pro_expires_at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })
    : null;

  async function cancelSubscription() {
    if (!user || !window.confirm("Cancel your subscription? You keep Pro until the end of the period you paid for.")) return;
    setCancelState("working");
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/paypal/cancel-subscription", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await res.json();
      if (!result.success) throw new Error(result.error);
      setAccount((a) => (a ? { ...a, subscription_status: "cancelled" } : a));
      setCancelState("idle");
    } catch {
      setCancelState("error");
    }
  }

  function handleUpgradeClick() {
    if (!user) {
      if (typeof window !== "undefined") {
        sessionStorage.setItem("tatai_login_redirect", "/upgrade");
      }
      setShowLogin(true);
    }
  }

  useEffect(() => {
    if (user && typeof window !== "undefined") {
      sessionStorage.removeItem("tatai_login_redirect");
    }
  }, [user]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const paypalStatus = params.get("paypal");
    const token = params.get("token");

    // Wait until we know who is signed in: the payment can only be given to an account.
    if (loading) return;
    if (paypalStatus === "return" && token) {
      if (!user) return;
      window.history.replaceState({}, "", "/upgrade");

      const capture = async () => {
        try {
          let authHeader = "";
          if (user) {
            const idToken = await user.getIdToken();
            authHeader = `Bearer ${idToken}`;
          }
          const res = await fetch("/api/paypal/capture-order", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(authHeader ? { Authorization: authHeader } : {}),
            },
            body: JSON.stringify({ orderID: token }),
          });
          const result = await res.json();
          if (result.success) {
            setSuccess(true);
            setTimeout(() => router.push("/"), 2500);
          }
        } catch { /* silent */ }
      };

      if (user) capture();
    } else if (paypalStatus === "cancel") {
      window.history.replaceState({}, "", "/upgrade");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loading]);

  const price = billing === "yearly" ? "79.99" : "9.99";
  const period = billing === "yearly" ? "a year" : "a month";

  const faq: [string, string][] = [
    [
      "How do I pay?",
      "With PayPal, or with a card through PayPal. Paying by card does not need a PayPal account.",
    ],
    renewing
      ? [
          "How do I cancel?",
          "Open this page while signed in and choose Cancel subscription. You keep Pro until the end of the period you already paid for.",
        ]
      : [
          "What happens when the period ends?",
          "Your account goes back to Free and nothing is charged again. You can buy another period at any time, and time you have left is kept.",
        ],
  ];

  return (
    <div className="min-h-screen bg-white dark:bg-ink-950 text-neutral-900 dark:text-white">
      <header className="flex items-center px-4 sm:px-6 h-14 border-b border-neutral-200/70 dark:border-white/[0.06]">
        <button
          onClick={() => router.push("/")}
          className="flex items-center gap-2 text-sm text-neutral-500 dark:text-white/50 hover:text-neutral-900 dark:hover:text-white transition-colors w-20"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
        <div className="flex items-center gap-2 mx-auto">
          <TataILogo className="w-6 h-6" />
          <span className="font-semibold tracking-tight">tatAI</span>
        </div>
        <div className="w-20" />
      </header>

      {success ? (
        <div className="text-center px-4 py-28">
          <div className="w-16 h-16 rounded-2xl bg-emerald-500 flex items-center justify-center mx-auto mb-6">
            <Check className="w-8 h-8 text-white" strokeWidth={2.5} />
          </div>
          <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight mb-3">You are on Pro</h2>
          <p className="text-neutral-500 dark:text-white/50">The message limit is lifted and tatAI Max is unlocked.</p>
          <p className="text-neutral-400 dark:text-white/30 text-sm mt-2">Taking you back to the chat…</p>
        </div>
      ) : (
        <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-12 sm:pt-20 pb-20">
          <div className="text-center max-w-4xl mx-auto">
            <h1 className="text-[40px] sm:text-[64px] font-semibold tracking-[-0.035em] leading-[1.02]">Stop counting messages.</h1>
            <p className="mt-5 text-lg sm:text-xl text-neutral-500 dark:text-white/55 leading-relaxed max-w-2xl mx-auto">
              Pro removes the message limit, adds tatAI Max for the hard problems, and gives you far more images
              every day.
            </p>
          </div>

          {/* Billing period */}
          <div className="flex justify-center mt-9">
            <div role="radiogroup" aria-label="Billing period" className="inline-flex p-1 rounded-full bg-neutral-100 dark:bg-white/[0.06]">
              {(["monthly", "yearly"] as const).map((b) => (
                <button
                  key={b}
                  role="radio"
                  aria-checked={billing === b}
                  onClick={() => setBilling(b)}
                  className={`px-5 py-2 rounded-full text-sm font-medium transition-colors flex items-center gap-2 ${
                    billing === b
                      ? "bg-white dark:bg-white/[0.14] text-neutral-900 dark:text-white shadow-sm"
                      : "text-neutral-500 dark:text-white/50 hover:text-neutral-800 dark:hover:text-white/80"
                  }`}
                >
                  {b === "monthly" ? "Monthly" : "Yearly"}
                  {b === "yearly" && <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">Save $40</span>}
                </button>
              ))}
            </div>
          </div>

          {/* Plans */}
          <div className="grid md:grid-cols-[1fr_1.2fr] gap-5 mt-9 items-stretch">
            <section className="rounded-3xl border border-neutral-200 dark:border-white/[0.08] p-7 sm:p-9 flex flex-col">
              <h2 className="text-[17px] font-semibold text-neutral-500 dark:text-white/55">Free</h2>
              <p className="mt-3 text-[52px] font-semibold tracking-[-0.03em] leading-none">$0</p>
              <p className="mt-2 text-sm text-neutral-500 dark:text-white/45">What you have now</p>
              <ul className="mt-7 space-y-3 text-[15px] text-neutral-600 dark:text-white/65 flex-1">
                {FREE_FEATURES.map((f) => (
                  <li key={f} className="flex gap-3">
                    <Check className="w-4 h-4 mt-1 shrink-0 text-neutral-400 dark:text-white/35" />
                    {f}
                  </li>
                ))}
              </ul>
            </section>

            <section className="order-first md:order-none rounded-3xl bg-brand-600 dark:bg-brand-500/[0.14] dark:ring-1 dark:ring-brand-400/30 text-white p-7 sm:p-9 flex flex-col">
              <h2 className="text-[17px] font-semibold text-white/80 dark:text-brand-300 flex items-center gap-2">
                <Crown className="w-4 h-4" /> Pro
              </h2>
              <p className="mt-3 text-[52px] font-semibold tracking-[-0.03em] leading-none">
                ${price}
                <span className="text-lg font-medium text-white/60 tracking-normal"> {period}</span>
              </p>
              <p className="mt-2 text-sm text-white/70">
                {billing === "yearly" ? "That is $6.67 a month, $40 less than paying monthly." : "Or $79.99 a year, which saves $40."}
              </p>
              <ul className="mt-7 space-y-3 text-[15px] text-white/95 flex-1">
                {PRO_FEATURES.map((f) => (
                  <li key={f} className="flex gap-3">
                    <Check className="w-4 h-4 mt-1 shrink-0 text-white dark:text-brand-300" />
                    {f}
                  </li>
                ))}
              </ul>

              <div className="mt-8">
                {loading ? (
                  <div className="w-full h-12 rounded-xl bg-white/25 dark:bg-white/[0.08] animate-pulse" />
                ) : isPro ? (
                  <div className="rounded-xl bg-white/15 dark:bg-white/[0.06] border border-white/25 dark:border-white/[0.1] px-4 py-3.5 text-center">
                    <p className="text-sm font-semibold">You are on Pro</p>
                    <p className="text-white/75 text-xs mt-1">
                      {!proUntil
                        ? "Your Pro access is active."
                        : renews
                          ? `Renews automatically on ${proUntil}.`
                          : `Active until ${proUntil}. It will not renew.`}
                    </p>
                    {renews && (
                      <button
                        onClick={cancelSubscription}
                        disabled={cancelState === "working"}
                        className="mt-2.5 text-xs text-white/75 underline underline-offset-2 hover:text-white disabled:opacity-50"
                      >
                        {cancelState === "working" ? "Cancelling…" : "Cancel subscription"}
                      </button>
                    )}
                    {cancelState === "error" && (
                      <p className="text-red-200 text-xs mt-2">The subscription was not cancelled. Try again, or contact support.</p>
                    )}
                  </div>
                ) : user ? (
                  <PayPalBox
                    plan={billing}
                    onSuccess={() => { setSuccess(true); setTimeout(() => router.push("/"), 2500); }}
                  />
                ) : (
                  <button
                    onClick={handleUpgradeClick}
                    className="w-full py-3.5 rounded-xl bg-white text-brand-700 text-[15px] font-semibold hover:bg-white/90 active:scale-[0.99] transition-all flex items-center justify-center gap-2"
                  >
                    <LogIn className="w-4 h-4" />
                    Sign in to get Pro
                  </button>
                )}
                {!isPro && renewing !== null && (
                  <p className="mt-3 text-center text-xs text-white/65">
                    {renewing
                      ? "Renews automatically. Cancel at any time from this page."
                      : `One payment for ${billing === "yearly" ? "the year" : "the month"}. It does not renew by itself.`}
                  </p>
                )}
              </div>
            </section>
          </div>

          {/* Side by side */}
          <section className="mt-16 sm:mt-20" aria-labelledby="compare-title">
            <h2 id="compare-title" className="text-2xl sm:text-3xl font-semibold tracking-tight">Free and Pro, side by side</h2>
            <div className="mt-6 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-[15px]">
                <thead>
                  <tr className="text-sm text-neutral-500 dark:text-white/45">
                    <th scope="col" className="font-medium py-3 pr-4 w-1/2"><span className="sr-only">Feature</span></th>
                    <th scope="col" className="font-medium py-3 px-4">Free</th>
                    <th scope="col" className="font-medium py-3 pl-4 text-brand-600 dark:text-brand-300">Pro</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200 dark:divide-white/[0.07] border-y border-neutral-200 dark:border-white/[0.07]">
                  {COMPARE.map(([label, free, pro]) => (
                    <tr key={label}>
                      <th scope="row" className="font-normal py-3.5 pr-4 text-neutral-700 dark:text-white/75">{label}</th>
                      {[free, pro].map((value, i) => (
                        <td key={i} className={`py-3.5 ${i === 0 ? "px-4 text-neutral-500 dark:text-white/50" : "pl-4 font-medium"}`}>
                          {value ?? (
                            <>
                              <Minus className="w-4 h-4 text-neutral-300 dark:text-white/25" aria-hidden />
                              <span className="sr-only">Not included</span>
                            </>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-neutral-400 dark:text-white/35">
              *Fair use applies. See the <a href="/terms" className="underline hover:text-neutral-600 dark:hover:text-white/60">Terms</a>.
            </p>
          </section>

          {/* Questions */}
          <section className="mt-16 sm:mt-20 max-w-3xl" aria-labelledby="faq-title">
            <h2 id="faq-title" className="text-2xl sm:text-3xl font-semibold tracking-tight">Questions</h2>
            <dl className="mt-6 divide-y divide-neutral-200 dark:divide-white/[0.07] border-y border-neutral-200 dark:border-white/[0.07]">
              {faq.map(([q, a]) => (
                <div key={q} className="py-5">
                  <dt className="font-semibold">{q}</dt>
                  <dd className="mt-1.5 text-neutral-600 dark:text-white/60 leading-relaxed">{a}</dd>
                </div>
              ))}
            </dl>
          </section>
        </main>
      )}
    </div>
  );
}
