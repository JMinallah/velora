"use client";

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { NotificationBell } from "./NotificationBell";
import { Compass, FileText, Home, Menu, Settings, Sparkles } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type MouseEvent } from "react";

export function Header({ missionHref = "/onboarding" }: { missionHref?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);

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
    setOpen(false);
    router.push(href);
  };

  const mobileNavItems = [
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
    <header className="sticky top-0 z-20 flex h-14 items-center gap-4 bg-sidebar/95 px-4 shadow-sm supports-backdrop-filter:backdrop-blur lg:h-15 lg:px-6">
      <Link href="/" className="flex items-center gap-2 font-semibold md:hidden">
        <Sparkles className="h-5 w-5 text-primary" aria-hidden />
        <span>Velora</span>
      </Link>

      <div className="ml-auto flex items-center gap-1">
        <NotificationBell />
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 md:hidden"
            aria-label="Open navigation menu"
          >
            <Menu className="h-5 w-5" />
          </SheetTrigger>
          <SheetContent side="left" className="flex flex-col">
            <SheetHeader>
              <SheetTitle className="sr-only">Navigation menu</SheetTitle>
              <SheetDescription className="sr-only">
                Navigate between dashboard, active mission, documents, and settings.
              </SheetDescription>
            </SheetHeader>
            <nav className="grid gap-2 text-lg font-medium">
              <Link
                href="/"
                onClick={(event) => handleNavClick(event, "/")}
                className="flex items-center gap-2 text-lg font-semibold"
              >
                <Sparkles className="h-5 w-5 text-primary" aria-hidden />
                <span>Velora</span>
              </Link>
              {mobileNavItems.map((item, index) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.label}
                    href={item.href}
                    onClick={(event) => handleNavClick(event, item.href)}
                    className={`mx-[-0.65rem] flex items-center gap-4 rounded-xl px-3 py-2 hover:text-foreground ${
                      index === 0 ? "mt-3" : ""
                    } ${
                      item.active
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground"
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 ${
                        item.active ? "text-primary" : "text-muted-foreground"
                      }`}
                      aria-hidden
                    />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
            <p className="mt-auto text-xs text-muted-foreground">
              <Link href="/privacy" onClick={() => setOpen(false)} className="hover:underline">Privacy</Link> ·{" "}
              <Link href="/terms" onClick={() => setOpen(false)} className="hover:underline">Terms</Link>
            </p>
          </SheetContent>
        </Sheet>
      </div>
    </header>
  );
}
