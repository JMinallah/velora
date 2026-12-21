"use client";

import { Compass, FileText, Home, Settings, Sparkles } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { MouseEvent } from "react";

export function Sidebar({ missionHref = "/onboarding" }: { missionHref?: string }) {
  const pathname = usePathname();
  const router = useRouter();

  const handleNavClick = (
    event: MouseEvent<HTMLAnchorElement>,
    href: string,
  ) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();
    router.push(href);
  };

  const navItems = [
    { href: "/", label: "Dashboard", icon: Home, active: pathname === "/" },
    {
      href: missionHref,
      label: "Active mission",
      icon: Compass,
      active: pathname?.startsWith("/mission") ?? false,
    },
    {
      href: "/documents",
      label: "Documents",
      icon: FileText,
      active: pathname?.startsWith("/documents") ?? false,
    },
    {
      href: "/settings",
      label: "Settings",
      icon: Settings,
      active: pathname?.startsWith("/settings") ?? false,
    },
  ];

  return (
    <div className="sticky top-0 z-30 hidden h-screen bg-sidebar shadow-sm md:block">
      <div className="flex h-full max-h-screen flex-col gap-2">
        <div className="flex h-14 items-center px-4 lg:h-15 lg:px-6">
          <Link href="/" className="flex items-center gap-2 font-semibold">
            <Sparkles className="h-5 w-5 text-primary" aria-hidden />
            <span>Velora</span>
          </Link>
        </div>
        <div className="flex-1 pt-6">
          <nav className="grid items-start px-2 text-sm font-medium lg:px-4" aria-label="Main navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.label}
                  href={item.href}
                  onClick={(event) => handleNavClick(event, item.href)}
                  className={`flex items-center gap-3 rounded-lg px-3 py-2 transition-all hover:text-primary ${
                    item.active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-sidebar-foreground"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${
                      item.active ? "text-primary" : "text-sidebar-foreground"
                    }`}
                    aria-hidden
                  />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
        <p className="px-4 pb-4 text-xs text-muted-foreground lg:px-6">
          <Link href="/privacy" className="hover:underline">Privacy</Link> ·{" "}
          <Link href="/terms" className="hover:underline">Terms</Link>
        </p>
      </div>
    </div>
  );
}
