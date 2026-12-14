import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Penny — a little saved, together.",
  description:
    "Your personal AI savings assistant. A simulated hackathon demo.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
