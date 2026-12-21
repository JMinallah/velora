"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { AiStatusBanner } from "@/components/AiStatusBanner";
import { ConsentGate } from "@/components/ConsentGate";

const PUBLIC_PATHS = ["/signin", "/privacy", "/terms"];

/**
 * Separates public pages (/signin, /privacy, /terms) from the authenticated
 * app shell, so signed-out visitors don't see app navigation or trigger
 * spurious 401 API calls. Also owns the single /api/missions fetch shared by
 * Sidebar and Header, refreshing on route changes so creating a first mission
 * updates the nav link immediately.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname?.startsWith(`${p}/`));
  const [missionHref, setMissionHref] = useState("/onboarding");

  useEffect(() => {
    if (isPublic) return;
    let cancelled = false;

    async function loadMissionHref() {
      try {
        const response = await fetch("/api/missions");
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data?.success) return;
        const latestMissionId = data.data?.[0]?.id;
        if (!cancelled) {
          setMissionHref(latestMissionId ? `/mission/${latestMissionId}` : "/onboarding");
        }
      } catch {
        // Keep the current link on transient failure.
      }
    }

    loadMissionHref();
    return () => {
      cancelled = true;
    };
  }, [isPublic, pathname]);

  if (isPublic) {
    return <>{children}</>;
  }

  return (
    <>
      <ConsentGate />
      <div className="grid min-h-screen w-full md:grid-cols-[220px_1fr] lg:grid-cols-[280px_1fr]">
        <Sidebar missionHref={missionHref} />
        <div className="flex flex-col bg-background">
          <Header missionHref={missionHref} />
          <main className="flex min-h-0 flex-1 flex-col gap-4 bg-muted/35 p-4 lg:gap-6 lg:p-6">
            <AiStatusBanner />
            {children}
          </main>
        </div>
      </div>
    </>
  );
}
