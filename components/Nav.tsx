"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const PAGES = [
  ["/", "Home"], ["/karthik", "Karthik"], ["/family", "Family"], ["/owner", "Mr Anand"],
  ["/rules", "Rules"], ["/health", "System health"], ["/how", "How it decides"],
] as const;

export function Nav() {
  const here = usePathname();
  return (
    <nav aria-label="Main">
      {PAGES.map(([href, label]) => (
        <Link key={href} href={href} aria-current={here === href ? "page" : undefined}>{label}</Link>
      ))}
    </nav>
  );
}
