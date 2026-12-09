"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

/** An address that does not exist goes to the main page instead of an error screen. */
export default function NotFound() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/");
  }, [router]);

  return (
    <main className="min-h-dvh flex items-center justify-center bg-white dark:bg-[#1c1c20] text-sm text-neutral-500 dark:text-white/50">
      {/* Runs as soon as the page arrives, before the app itself has loaded. */}
      <script dangerouslySetInnerHTML={{ __html: 'location.replace("/")' }} />
      <Link href="/" className="underline underline-offset-4">Opening tatAI…</Link>
    </main>
  );
}
