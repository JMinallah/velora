import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { HydrationMarker } from "@/components/HydrationMarker";
import { AppShell } from "@/components/layout/AppShell";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: "Velora - Your Transition AI",
  description: "An adaptive AI coordination agent for major life transitions.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="min-h-full">
        <HydrationMarker />
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
