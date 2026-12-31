import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pasalho Lite",
  description: "Operational system for Pasalho's first store.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className={process.env.PASALHO_DEMO === "sandbox-only" ? "practice-store" : undefined}>{children}</body>
    </html>
  );
}
