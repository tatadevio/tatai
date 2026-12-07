import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { TataILogo } from "@/components/Logo";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "Read tatAI's privacy policy to understand how we collect, use, and protect your data.",
};

export default function PrivacyPage() {
  const sections = [
    {
      title: "Information We Collect",
      content:
        "We collect information you provide directly to us, such as your name and email address when you create an account (via Firebase Authentication). We also collect usage data such as message activity, plan status, device/platform signals, and basic analytics (for example visitor sessions) to operate and improve tatAI.",
    },
    {
      title: "How We Use Your Information",
      content:
        "We use this information to provide and improve tatAI, authenticate users, enforce free/Pro limits, process payments, provide customer support, and keep the service secure. We do not sell your personal information to third parties for advertising.",
    },
    {
      title: "AI Processing (Important)",
      content:
        "When you chat with tatAI, your prompts and relevant conversation context are sent to third-party AI providers so we can generate responses, transcriptions, speech, web lookup results, and similar features. Those providers process the content to return results. Do not submit secrets, passwords, or highly sensitive personal data you are not comfortable sharing with AI processors.",
    },
    {
      title: "Data Storage & Security",
      content:
        "Account authentication is handled by Firebase. Application data such as conversation history (when saved), plan status, and support-related records may be stored using Redis/Upstash and related infrastructure. We use industry-standard security practices, but no online service can guarantee absolute security.",
    },
    {
      title: "Payments",
      content:
        "Payment processing is handled by PayPal. We do not store your full payment card details on our servers. Successful payments may be recorded (for example order ID, amount, and account link) so we can activate Pro access and keep admin records.",
    },
    {
      title: "Cookies & Local Storage",
      content:
        "We use cookies and browser storage to keep you signed in, remember preferences (such as theme/language), and track free-message limits on your device. You can control cookies through your browser settings.",
    },
    {
      title: "Your Rights",
      content:
        "Depending on your location, you may have rights to access, correct, or delete your personal information. Contact us to make a request. You can also use in-product account/delete options where available.",
    },
    {
      title: "Contact",
      content:
        "Questions about privacy: hostwenty@gmail.com or the Contact form at /contact.",
    },
    {
      title: "Changes to This Policy",
      content:
        "We may update this Privacy Policy from time to time. We will post the updated policy on this page with a revised date.",
    },
  ];

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-ink-950">
      <header className="flex items-center gap-4 px-6 py-4 border-b border-neutral-200 dark:border-white/[0.06] bg-white dark:bg-ink-900 sticky top-0 z-10">
        <Link href="/" className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/[0.08] transition-colors text-neutral-500 dark:text-white/40">
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div className="flex items-center gap-2">
          <TataILogo className="w-6 h-6" />
          <span className="font-bold text-neutral-900 dark:text-white tracking-tight">tatAI</span>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-6 py-12">
        <div className="mb-10">
          <h1 className="text-3xl font-bold text-neutral-900 dark:text-white mb-2">Privacy Policy</h1>
          <p className="text-neutral-500 dark:text-white/40 text-sm">
            Last updated:{" "}
            {new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}
          </p>
        </div>

        <div className="space-y-6">
          {sections.map(({ title, content }) => (
            <div key={title} className="bg-white dark:bg-ink-900 border border-neutral-200 dark:border-white/[0.07] rounded-2xl p-6">
              <h2 className="font-semibold text-neutral-900 dark:text-white mb-2">{title}</h2>
              <p className="text-sm text-neutral-600 dark:text-white/50 leading-relaxed">{content}</p>
            </div>
          ))}
        </div>

        <div className="mt-8 text-center">
          <p className="text-xs text-neutral-400 dark:text-white/25">
            Questions?{" "}
            <a href="/contact" className="text-brand-500 hover:underline">Contact us</a>
            {" "}or email{" "}
            <a href="mailto:hostwenty@gmail.com" className="text-brand-500 hover:underline">hostwenty@gmail.com</a>
          </p>
        </div>
      </div>
    </div>
  );
}
