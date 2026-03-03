import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Context Engineering Studio",
  description: "See how context shapes AI responses — 6 strategies, side by side, streaming in real time.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
