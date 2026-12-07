import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { TataILogo } from "@/components/Logo";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "Read the Terms of Service for tatAI, the AI assistant product by tatadev LLC.",
};

export default function TermsPage() {
  const sections = [
    {
      title: "Acceptance of Terms",
      content:
        "By accessing and using tatAI, you accept and agree to be bound by these Terms of Service. If you do not agree, do not use the service.",
    },
    {
      title: "Description of Service",
      content:
        "tatAI is an AI assistant product operated by tatadev LLC. It provides chat and related features (such as file analysis, voice, and web lookup where available). Flash, Nova, and Orion are product tier names inside tatAI. Responses are generated using third-party AI models selected by tatadev for each tier.",
    },
    {
      title: "No Guarantee of Accuracy",
      content:
        "AI outputs can be wrong, incomplete, or outdated. tatAI does not guarantee accuracy. You are responsible for verifying important information (legal, medical, financial, safety-critical, or academic) from authoritative sources before relying on it.",
    },
    {
      title: "User Accounts",
      content:
        "You may need an account to use certain features. You are responsible for keeping your login secure and for activity under your account. Notify us promptly of unauthorized access.",
    },
    {
      title: "Acceptable Use",
      content:
        "You agree not to use tatAI for illegal activity, fraud, scams, malware, exploitation of minors, violent crime assistance, or attempts to bypass security, rate limits, or payment systems. We may suspend or terminate accounts that violate these terms or applicable law.",
    },
    {
      title: "Free Plan Limits",
      content:
        "Free accounts are limited (currently about 10 messages every 5 hours for signed-in free users; guests have a smaller trial limit). Limits may change. When you reach the limit, you can wait for reset or upgrade to Pro.",
    },
    {
      title: "Subscriptions & Payments",
      content:
        "Pro plans unlock higher usage and Pro-tier features (such as Orion access). Current pricing includes monthly ($9.99) and yearly ($79.99) options, billed via PayPal. Prices may change with notice on the upgrade page. You may cancel future renewals according to PayPal/your payment method rules. Unless required by law, fees already paid for a billing period are generally non-refundable.",
    },
    {
      title: "Intellectual Property",
      content:
        "The tatAI brand, design, and software are owned by tatadev LLC / tatAI. Subject to these terms and third-party model provider rules, you may use content you create with tatAI for your own purposes. You retain responsibility for how you use generated content.",
    },
    {
      title: "Third-Party Services",
      content:
        "tatAI relies on third-party services including authentication (Firebase), infrastructure/storage (such as Redis/Upstash and hosting), payments (PayPal), and AI providers. Their outages or policy changes may affect tatAI.",
    },
    {
      title: "Disclaimer of Warranties",
      content:
        "tatAI is provided \"as is\" without warranties of any kind, to the maximum extent permitted by law.",
    },
    {
      title: "Limitation of Liability",
      content:
        "To the maximum extent permitted by law, tatadev LLC shall not be liable for indirect, incidental, special, consequential, or lost-profit damages arising from your use of the service.",
    },
    {
      title: "Contact",
      content:
        "Questions: hostwenty@gmail.com or https://www.tatai.cloud/contact",
    },
    {
      title: "Changes to Terms",
      content:
        "We may update these terms from time to time. Continued use after changes means you accept the updated terms. Significant changes may also be communicated by email when possible.",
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
          <h1 className="text-3xl font-bold text-neutral-900 dark:text-white mb-2">Terms of Service</h1>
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
