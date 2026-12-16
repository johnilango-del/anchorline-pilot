"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Fetches fresh figures once a minute while the page is being looked at. */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) router.refresh(); }, 60_000);
    return () => clearInterval(t);
  }, [router]);
  return null;
}
