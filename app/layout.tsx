import type { Metadata } from "next";
import Link from "next/link";
import { Nav } from "@/components/Nav";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Anchorline pilot", template: "%s · Anchorline pilot" },
  description: "A news-driven paper-trading pilot run by Anchorline Capital, 17 to 20 December 2026.",
  robots: { index: false },
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="site">
          <div>
            <Link href="/" className="brand">Anchorline pilot</Link>
            <Nav />
          </div>
        </header>
        <main>{children}</main>
        <footer className="site">
          Pretend money in a paper-trading account, at real US market prices. All times are India time. Not investment advice.
        </footer>
      </body>
    </html>
  );
}
