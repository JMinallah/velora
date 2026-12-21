"use client";

import { AiMessage } from "@/components/AiMessage";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import type { DocumentRecord, MessageRecord, MissionRecord, TaskRecord, EventRecord, ReminderRecord } from "@/domain/collections";
import { Message } from "@/types";
import { Bell, Menu, Plus, Send, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MissionHeader } from "@/components/mission/MissionHeader";
import { TaskList } from "@/components/mission/TaskList";
import { readChatStream } from "@/lib/chat-stream";
import { ConfirmationCard, type ConfirmationEffect } from "@/components/mission/ConfirmationCard";
import { UndoBar } from "@/components/mission/UndoBar";
import { ReplanCard } from "@/components/mission/ReplanCard";
import { summarizeEvent } from "@/lib/format-event";
import type { PendingActionStatus } from "@/types";
import { notifyAiUsage, useAiStatus } from "@/lib/use-ai-status";

const MAX_CHAT_CHARS = 4000;

// Rate limits, AI disabled/overloaded/out of quota carry messages written for
// users ("try again in 40 seconds"); anything else stays generic.
const USER_FACING_CHAT_ERRORS = ["rate_limited", "agent_disabled", "llm_transient", "llm_quota"];

class ChatError extends Error {
  constructor(message: string, readonly userFacing: boolean) {
    super(message);
  }
}

type MissionViewModel = MissionRecord & {
  tasks: TaskRecord[];
  messages: MessageRecord[];
  documents: DocumentRecord[];
  events?: EventRecord[];
  reminders?: ReminderRecord[];
};

let localMessageSeq = 0;
function nextLocalId(prefix: string) {
  localMessageSeq += 1;
  return `${prefix}-${localMessageSeq}`;
}

/** Real signed upload straight from the chat attachment menu (no fake filename stubs). */
async function uploadMissionDocument(missionId: string, file: File): Promise<DocumentRecord> {
  const errorOf = async (res: Response, fallback: string) => {
    const data = await res.json().catch(() => null);
    return new Error(typeof data?.error === "string" ? data.error : fallback);
  };
  const start = await fetch(`/api/missions/${missionId}/documents/uploads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: file.name, contentType: file.type, size: file.size }),
  });
  if (!start.ok) throw await errorOf(start, "Couldn't start the upload.");
  const { uploadId, url, headers } = (await start.json()).data;

  const put = await fetch(url, { method: "PUT", headers, body: file });
  if (!put.ok) throw await errorOf(put, "The upload failed.");

  const done = await fetch(`/api/missions/${missionId}/documents/uploads/${uploadId}/complete`, { method: "POST" });
  if (!done.ok) throw await errorOf(done, "The upload couldn't be verified.");
  return (await done.json()).data;
}

export default function MissionPage() {
  const params = useParams();
  const router = useRouter();
  const requestedId = Array.isArray(params?.id) ? params.id[0] : (params?.id ?? "");
  const [draftsByMission, setDraftsByMission] = useState<Record<string, string>>({});
  const [missions, setMissions] = useState<Record<string, MissionViewModel>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const aiStatus = useAiStatus();
  // Bumped after each chat turn / decision so the undo bar re-checks.
  const [chatRevision, setChatRevision] = useState(0);
  const [selectedDocIdsByMission, setSelectedDocIdsByMission] = useState<Record<string, string[]>>({});
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Never silently substitute a different mission when the URL ID doesn't exist.
  const activeMissionId = requestedId;
  const activeMission = activeMissionId ? missions[activeMissionId] : undefined;
  const draft = draftsByMission[activeMissionId] ?? "";
  const setDraft = (value: string) =>
    setDraftsByMission((cur) => ({ ...cur, [activeMissionId]: value }));
  const selectedDocIds = selectedDocIdsByMission[activeMissionId] ?? [];
  const activeMissionDocuments = activeMission?.documents ?? [];
  const activeMissionTasks = activeMission?.tasks ?? [];
  const selectedDocuments = selectedDocIds
    .map((id) => activeMissionDocuments.find((d) => d.id === id))
    .filter((d): d is DocumentRecord => Boolean(d));

  // Scroll chat only when switching missions or when messages arrive/stream — never on task edits.
  const messageCount = activeMission?.messages.length ?? 0;
  const lastMessageLength = messageCount > 0 ? (activeMission?.messages[messageCount - 1]?.text.length ?? 0) : 0;
  useEffect(() => {
    const container = messageListRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: "auto" });
  }, [activeMissionId, messageCount, lastMessageLength]);

  // Fetch missions list on mount
  useEffect(() => {
    let cancelled = false;

    async function loadMissions() {
      try {
        setIsLoading(true);
        setError(null);

        const res = await fetch(`/api/missions`);
        const json = await res.json().catch(() => ({}));
        if (!json?.success) throw new Error(json?.error || "failed");

        if (!cancelled) {
          setMissions((cur) =>
            Object.fromEntries(
              (json.data || []).map((m: MissionRecord) => [
                m.id,
                { messages: [], tasks: [], documents: [], ...(cur[m.id] as Partial<MissionViewModel> | undefined), ...m },
              ])
            ) as Record<string, MissionViewModel>
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load missions");
        }
        console.error("Failed to load missions", err);
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    loadMissions();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load details for the active mission only if it exists in the user's missions.
  const missionExists = Boolean(activeMission?.id);
  useEffect(() => {
    if (!activeMissionId || !missionExists) return;

    let cancelled = false;

    async function loadDetails(id: string) {
      try {
        const [tasksRes, messagesRes, documentsRes, eventsRes, remindersRes] = await Promise.all([
          fetch(`/api/missions/${id}/tasks`),
          fetch(`/api/missions/${id}/messages`),
          fetch(`/api/missions/${id}/documents`),
          fetch(`/api/missions/${id}/events`),
          fetch(`/api/reminders?missionId=${id}`),
        ]);

        const tasksJson = await tasksRes.json();
        const messagesJson = await messagesRes.json();
        const documentsJson = await documentsRes.json();
        const eventsJson = await eventsRes.json();
        const remindersJson = await remindersRes.json();

        if (!tasksJson?.success && tasksRes.ok) throw new Error("Failed to fetch tasks");
        if (!messagesJson?.success && messagesRes.ok) throw new Error("Failed to fetch messages");
        if (!documentsJson?.success && documentsRes.ok) throw new Error("Failed to fetch documents");

        if (cancelled) return;

        setMissions((current) => {
          if (!current[id]) return current;
          return {
            ...current,
            [id]: {
              ...current[id],
              tasks: tasksJson?.data ?? [],
              messages: messagesJson?.data ?? [],
              documents: documentsJson?.data ?? [],
              events: eventsJson?.data ?? [],
              reminders: remindersJson?.data ?? [],
            },
          };
        });
      } catch (err) {
        console.error("Failed to load mission details", err);
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load mission details");
        }
      }
    }

    loadDetails(activeMissionId);
    return () => {
      cancelled = true;
    };
  }, [activeMissionId, missionExists]);

  const addSelectedDocument = (documentId: string) => {
    setSelectedDocIdsByMission((cur) => {
      const existing = cur[activeMissionId] ?? [];
      if (existing.includes(documentId)) return cur;
      return { ...cur, [activeMissionId]: [...existing, documentId] };
    });
    setAttachmentMenuOpen(false);
  };

  const removeSelectedDocument = (documentId: string) => {
    setSelectedDocIdsByMission((cur) => ({
      ...cur,
      [activeMissionId]: (cur[activeMissionId] ?? []).filter((id) => id !== documentId),
    }));
  };

  const handleBrowseDevice = () => {
    setAttachmentMenuOpen(false);
    fileInputRef.current?.click();
  };

  const handleDeviceSelection = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length || !activeMissionId) return;

    const missionId = activeMissionId;
    setIsUploading(true);
    setUploadNotice(null);
    try {
      const consentRes = await fetch("/api/consent").catch(() => null);
      const consentData = consentRes?.ok ? await consentRes.json().catch(() => null) : null;
      const aiReadingAllowed = Boolean(consentData?.data?.documentAi);

      for (const file of files) {
        setUploadNotice(`Uploading ${file.name}…`);
        let uploaded = await uploadMissionDocument(missionId, file);
        if (aiReadingAllowed) {
          setUploadNotice(`Uploaded ${file.name} — reading details…`);
          const readRes = await fetch(`/api/missions/${missionId}/documents/${uploaded.id}/extract`, { method: "POST" }).catch(() => null);
          const readData = readRes ? await readRes.json().catch(() => null) : null;
          if (readRes?.ok && readData?.success) uploaded = readData.data;
        }
        setMissions((cur) => {
          const m = cur[missionId];
          if (!m) return cur;
          return { ...cur, [missionId]: { ...m, documents: [uploaded, ...m.documents.filter((d) => d.id !== uploaded.id)] } };
        });
        setSelectedDocIdsByMission((cur) => ({
          ...cur,
          [missionId]: [...new Set([...(cur[missionId] ?? []), uploaded.id])],
        }));
      }
      setUploadNotice(
        aiReadingAllowed
          ? "Uploaded. Confirm extracted details on Documents before Velora treats them as facts."
          : "Uploaded privately to this mission. Turn on AI reading in Documents or Settings to extract details."
      );
      void refreshEvents(missionId);
    } catch (err) {
      setUploadNotice(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setIsUploading(false);
    }
  };

  // Keep tasks and recent activity in sync after Velora or a confirmation changes state.
  const fetchTasks = async (missionId: string) => {
    const res = await fetch(`/api/missions/${missionId}/tasks`).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    return data?.success ? (data.data as TaskRecord[]) : null;
  };

  const refreshEvents = async (missionId: string) => {
    const res = await fetch(`/api/missions/${missionId}/events`).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (data?.success) {
      setMissions((cur) => (cur[missionId] ? { ...cur, [missionId]: { ...cur[missionId], events: data.data as EventRecord[] } } : cur));
    }
  };

  const handleSendMessage = async () => {
    if (isSending) return;
    const trimmed = draft.trim();
    if (!trimmed && selectedDocuments.length === 0) return;

    const attachmentSummary = selectedDocuments.length
      ? `Referenced documents: ${selectedDocuments.map((d) => d.name).join(", ")}.`
      : "";
    const userText =
      trimmed && attachmentSummary
        ? `${trimmed}\n\n${attachmentSummary}`
        : trimmed || attachmentSummary;
    const docIdsToSend = selectedDocuments.map((d) => d.id);

    const missionId = activeMissionId;

    const userMessage: Message = {
      userId: "local",
      id: nextLocalId("msg"),
      type: "user",
      text: userText,
      createdAt: new Date().toISOString(),
    };

    setMissions((currentMissions) => {
      const currentMission = currentMissions[missionId];
      if (!currentMission) return currentMissions;
      return {
        ...currentMissions,
        [missionId]: {
          ...currentMission,
          messages: [...currentMission.messages, userMessage],
        },
      };
    });

    setDraftsByMission((cur) => ({ ...cur, [missionId]: "" }));
    setSelectedDocIdsByMission((cur) => ({ ...cur, [missionId]: [] }));
    setUploadNotice(null);

    setIsSending(true);
    const replyId = nextLocalId("reply");
    const updateMessages = (update: (messages: Message[]) => Message[]) =>
      setMissions((currentMissions) => {
        const currentMission = currentMissions[missionId];
        if (!currentMission) return currentMissions;
        return {
          ...currentMissions,
          [missionId]: { ...currentMission, messages: update(currentMission.messages) },
        };
      });

    try {
      const response = await fetch(`/api/missions/${missionId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify({
          message: userText,
          ...(docIdsToSend.length > 0 ? { documentIds: docIdsToSend } : {}),
        }),
      });
      if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("ndjson")) {
        const data = await response.json().catch(() => ({}));
        throw new ChatError(
          USER_FACING_CHAT_ERRORS.includes(data?.code) ? data.error : "Chat failed",
          USER_FACING_CHAT_ERRORS.includes(data?.code)
        );
      }

      updateMessages((messages) => [
        ...messages,
        { userId: "local", id: replyId, type: "reasoning", text: "", createdAt: new Date().toISOString() },
      ]);

      let finished = false;
      await readChatStream(response.body, (event) => {
        if (event.type === "text") {
          updateMessages((messages) =>
            messages.map((m) => (m.id === replyId ? { ...m, text: m.text + event.delta } : m))
          );
        } else if (event.type === "receipt") {
          const receipt: Message = {
            userId: "local",
            id: `${replyId}-receipt-${event.tool}-${Math.random().toString(36).slice(2)}`,
            type: "update",
            text: `✓ ${event.text}`,
            createdAt: new Date().toISOString(),
          };
          updateMessages((messages) => {
            const at = messages.findIndex((m) => m.id === replyId);
            return at < 0 ? [...messages, receipt] : [...messages.slice(0, at), receipt, ...messages.slice(at)];
          });
        } else if (event.type === "confirmation") {
          const card: Message = {
            userId: "local",
            id: `${replyId}-confirm-${event.action.id}`,
            type: "confirmation",
            text: event.action.summary,
            action: event.action,
            createdAt: new Date().toISOString(),
          };
          updateMessages((messages) => {
            const at = messages.findIndex((m) => m.id === replyId);
            return at < 0 ? [...messages, card] : [...messages.slice(0, at), card, ...messages.slice(at)];
          });
        } else if (event.type === "replan") {
          const card: Message = {
            userId: "local",
            id: `${replyId}-replan-${event.replan.id}`,
            type: "replan",
            text: event.replan.summary,
            replan: event.replan,
            createdAt: new Date().toISOString(),
          };
          updateMessages((messages) => {
            const at = messages.findIndex((m) => m.id === replyId);
            return at < 0 ? [...messages, card] : [...messages.slice(0, at), card, ...messages.slice(at)];
          });
        } else if (event.type === "done") {
          finished = true;
          updateMessages((messages) => messages.map((m) => (m.id === replyId ? { ...m, text: event.reply } : m)));
          if (event.receipts.length > 0) {
            void fetchTasks(missionId).then((reloaded) => {
              if (reloaded) setMissions((cur) => (cur[missionId] ? { ...cur, [missionId]: { ...cur[missionId], tasks: reloaded } } : cur));
            });
          }
          void refreshEvents(missionId);
        } else {
          throw new ChatError(
            USER_FACING_CHAT_ERRORS.includes(event.code) ? event.error : "Chat failed",
            USER_FACING_CHAT_ERRORS.includes(event.code)
          );
        }
      });
      if (!finished) throw new ChatError("Chat failed", false);
    } catch (error) {
      console.error("Mission chat error:", error);
      updateMessages((messages) => messages.filter((m) => m.id !== replyId || m.text));
      void refreshEvents(missionId);

      const fallbackMessage: Message = {
        userId: "local",
        id: nextLocalId("err"),
        type: "alert",
        text:
          error instanceof ChatError && error.userFacing
            ? error.message
            : "I couldn’t get a response right now. Please try again.",
        createdAt: new Date().toISOString(),
      };

      setMissions((currentMissions) => {
        const currentMission = currentMissions[missionId];
        if (!currentMission) return currentMissions;
        return {
          ...currentMissions,
          [missionId]: {
            ...currentMission,
            messages: [...currentMission.messages, fallbackMessage],
          },
        };
      });
    } finally {
      setIsSending(false);
      setChatRevision((n) => n + 1);
      notifyAiUsage();
    }
  };

  const handleUndone = async (description: string) => {
    const missionId = activeMissionId;
    const reloaded = await fetchTasks(missionId);
    void refreshEvents(missionId);
    setMissions((cur) => {
      const mission = cur[missionId];
      if (!mission) return cur;
      const note: Message = {
        userId: "local",
        id: nextLocalId("undo"),
        type: "update",
        source: "user",
        text: `↩ Undone: ${description}`,
        createdAt: new Date().toISOString(),
      };
      return {
        ...cur,
        [missionId]: {
          ...mission,
          tasks: reloaded ?? mission.tasks,
          messages: [...mission.messages, note],
        },
      };
    });
  };

  const handleDecided = (actionId: string, status: PendingActionStatus, effect?: ConfirmationEffect) => {
    const missionId = activeMissionId;
    setChatRevision((n) => n + 1);
    if (effect?.kind === "data-changed") {
      void fetchTasks(missionId).then((reloaded) => {
        if (reloaded) setMissions((cur) => (cur[missionId] ? { ...cur, [missionId]: { ...cur[missionId], tasks: reloaded } } : cur));
      });
    }
    if (effect?.kind === "mission-deleted") {
      const remaining = Object.keys(missions).filter((id) => id !== missionId);
      setMissions((cur) => {
        const next = { ...cur };
        delete next[missionId];
        return next;
      });
      router.replace(remaining.length > 0 ? `/mission/${remaining[0]}` : "/mission/new");
      return;
    }
    void refreshEvents(missionId);
    setMissions((cur) => {
      const mission = cur[missionId];
      if (!mission) return cur;
      return {
        ...cur,
        [missionId]: {
          ...mission,
          messages: mission.messages.map((m) =>
            m.action?.id === actionId ? { ...m, action: { ...m.action, status } } : m
          ),
          tasks:
            effect?.kind === "task-deleted" ? mission.tasks.filter((t) => t.id !== effect.taskId) : mission.tasks,
        },
      };
    });
  };

  const missionSwitcher = useMemo(
    () => Object.values(missions).filter(Boolean),
    [missions]
  );

  const customReminders = (activeMission?.reminders ?? []).filter(
    (r) => r.kind !== "task-due" && r.status === "scheduled"
  );

  const RemindersSection = activeMission ? (
    <div className="mb-6">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        <Bell className="h-4 w-4" aria-hidden />
        Reminders
      </h2>
      <div className="space-y-2">
        {customReminders.map((reminder) => (
          <div key={reminder.id} className="relative rounded-lg border border-border/50 bg-background p-3 shadow-sm">
            <button
              onClick={async () => {
                try {
                  const res = await fetch(`/api/reminders`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "cancel", id: reminder.id }),
                  });
                  if (res.ok) {
                    setMissions((cur) => ({
                      ...cur,
                      [activeMissionId]: {
                        ...(cur[activeMissionId] ?? {}),
                        reminders: (cur[activeMissionId]?.reminders ?? []).map((r) =>
                          r.id === reminder.id ? { ...r, status: "cancelled" as const } : r
                        ),
                      },
                    }));
                    void refreshEvents(activeMissionId);
                  }
                } catch (err) {
                  console.error("Failed to cancel reminder", err);
                }
              }}
              className="absolute top-2 right-2 text-muted-foreground hover:text-foreground"
              aria-label={`Cancel reminder "${reminder.title}"`}
              title="Cancel reminder"
            >
              <X className="h-3 w-3" />
            </button>
            <p className="pr-4 text-sm font-medium">{reminder.title}</p>
            {reminder.details && <p className="mt-1 text-xs text-muted-foreground">{reminder.details}</p>}
            <p className="mt-2 text-[10px] font-medium text-primary">
              {new Date(reminder.dueAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            </p>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Tasks with a due date remind you automatically.{" "}
          <Link href="/settings" className="underline">
            Reminder settings
          </Link>
        </p>
      </div>
    </div>
  ) : null;

  const RecentActivitySection = activeMission ? (
    <div className="mb-4">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Recent activity
      </h2>
      <div className="max-h-48 space-y-2 overflow-y-auto pr-1 text-sm text-muted-foreground">
        {(activeMission.events ?? [])
          .slice()
          .reverse()
          .slice(0, 8)
          .map((ev) => (
            <div key={ev.id}>
              <p className="truncate font-medium text-foreground/90">{ev.type.replace(/-/g, " ")}</p>
              <p className="line-clamp-2 text-xs">{summarizeEvent(ev)}</p>
            </div>
          ))}
        {(activeMission.events ?? []).length === 0 && (
          <p className="text-xs text-muted-foreground">No activity recorded yet.</p>
        )}
      </div>
    </div>
  ) : null;

  const MissionPanel = (
    <div className="flex flex-col gap-1">
      {missionSwitcher.map((mission) => {
        const isActive = mission.id === activeMissionId;
        return (
          <Link
            key={mission.id}
            href={`/mission/${mission.id}`}
            className={`rounded-md px-0 py-1 text-left transition-colors hover:text-foreground ${
              isActive ? "font-medium text-foreground" : "text-muted-foreground"
            }`}
          >
            <p className="font-medium">{mission.title}</p>
          </Link>
        );
      })}

      <Link
        href="/mission/new"
        className="mt-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        + New mission
      </Link>
      <Link
        href="/onboarding"
        className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        + Plan with AI
      </Link>
      {activeMission?.id && (
        <Link
          href={`/mission/${activeMissionId}/events`}
          className="mt-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          View mission events
        </Link>
      )}
    </div>
  );

  if (isLoading) {
    return (
      <div className="flex h-[calc(100dvh-8rem)] items-center justify-center text-sm text-muted-foreground">
        <p>Loading mission…</p>
      </div>
    );
  }

  if (error && !activeMission) {
    return (
      <div className="flex h-[calc(100dvh-8rem)] items-center justify-center text-sm text-destructive">
        <p role="alert">Couldn&apos;t load your missions: {error}</p>
      </div>
    );
  }

  if (!activeMission) {
    return (
      <div className="flex h-[calc(100dvh-8rem)] flex-col items-center justify-center rounded-2xl border border-dashed border-border/40 bg-background p-8 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Plus className="h-6 w-6" />
        </div>
        <h2 className="text-2xl font-semibold">
          {missionSwitcher.length === 0 ? "No missions found" : "Mission not found"}
        </h2>
        <p className="mt-2 max-w-sm text-muted-foreground">
          {missionSwitcher.length === 0
            ? "You haven't created any missions yet. Start by creating your first transition plan."
            : "We couldn't find that mission. It may have been deleted or the link may be incorrect."}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button asChild>
            <Link href={missionSwitcher.length === 0 ? "/mission/new" : "/"}>
              {missionSwitcher.length === 0 ? "Create a Mission" : "Back to dashboard"}
            </Link>
          </Button>
          {missionSwitcher.length === 0 && (
            <Button asChild variant="outline">
              <Link href="/onboarding">Plan with AI</Link>
            </Button>
          )}
        </div>
      </div>
    );
  }

  const canSend = !isSending && (Boolean(draft.trim()) || selectedDocuments.length > 0);

  return (
    <div className="grid gap-8 xl:min-h-[calc(100dvh-3.5rem)] xl:grid-cols-[minmax(0,1fr)_260px]">
      <div className="flex min-h-0 flex-col gap-8 xl:min-h-[calc(100dvh-3.5rem)]">
        <section className="flex min-h-0 flex-col gap-4 xl:flex-1">
          <div className="flex items-start justify-between gap-3">
            <MissionHeader
              mission={activeMission}
              tasks={activeMissionTasks}
              onUpdated={(updated) =>
                setMissions((cur) => ({ ...cur, [updated.id]: { ...cur[updated.id], ...updated } }))
              }
              onDeleted={() => {
                const remaining = Object.keys(missions).filter((id) => id !== activeMission.id);
                setMissions((cur) => {
                  const next = { ...cur };
                  delete next[activeMission.id];
                  return next;
                });
                router.replace(remaining.length > 0 ? `/mission/${remaining[0]}` : "/mission/new");
              }}
            />
            <Sheet>
              <SheetTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0 gap-2 shadow-sm xl:hidden"
                >
                  <Menu className="h-4 w-4" />
                  Details
                </Button>
              </SheetTrigger>
              <SheetContent
                side="right"
                className="w-[min(20rem,calc(100vw-1.5rem))] overflow-y-auto p-5"
              >
                <SheetHeader className="p-0">
                  <SheetTitle>Mission details</SheetTitle>
                  <SheetDescription className="sr-only">
                    View reminders, recent activity, and switch between missions.
                  </SheetDescription>
                </SheetHeader>
                <div className="mt-5">
                  {RemindersSection}
                  {RecentActivitySection}
                  <h2 className="mb-3 mt-4 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                    Missions
                  </h2>
                  {MissionPanel}
                </div>
              </SheetContent>
            </Sheet>
          </div>

          {error ? (
            <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
              {error}
            </div>
          ) : null}

          <div className="flex min-h-0 max-h-[calc(100dvh-16rem)] flex-col gap-3 overflow-hidden rounded-2xl bg-background px-3 pt-3 pb-2 md:max-h-[calc(100dvh-17rem)] md:px-4 md:pt-4 md:pb-2 xl:max-h-none xl:flex-1">
            <div
              ref={messageListRef}
              className="min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto pr-1"
            >
              <AnimatePresence initial={false}>
                {activeMission.messages.map((message) => (
                  <motion.div
                    key={message.id}
                    layout
                    initial={{ opacity: 0, y: -10, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.98 }}
                    transition={{ duration: 0.25, ease: "easeOut" }}
                  >
                    {message.type === "confirmation" ? (
                      <ConfirmationCard message={message} missionId={activeMissionId} onDecided={handleDecided} />
                    ) : message.type === "replan" ? (
                      <ReplanCard message={message} missionId={activeMissionId} />
                    ) : (
                      <AiMessage message={message} />
                    )}
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>

            <div className="shrink-0 border-t border-border/60 pt-2 md:pt-3">
              <UndoBar missionId={activeMissionId} refreshKey={chatRevision} onUndone={handleUndone} />
              {uploadNotice && (
                <p role="status" className="mb-2 text-xs text-muted-foreground">
                  {uploadNotice}
                </p>
              )}
              {selectedDocuments.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-2">
                  {selectedDocuments.map((doc) => (
                    <div
                      key={doc.id}
                      className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted/60 px-2 py-1 text-xs"
                    >
                      <span className="max-w-40 truncate">{doc.name}</span>
                      {!(doc.extraction?.status === "done" && doc.extraction.verified) && (
                        <span className="text-[10px] text-amber-700 dark:text-amber-400">unverified</span>
                      )}
                      <button
                        type="button"
                        onClick={() => removeSelectedDocument(doc.id)}
                        aria-label={`Remove ${doc.name}`}
                        className="inline-flex h-4 w-4 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <Textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    if (canSend) void handleSendMessage();
                  }
                }}
                maxLength={MAX_CHAT_CHARS}
                placeholder="Ask about deadlines, dependencies, documents, or what should happen next..."
                className="min-h-12 resize-none border-0 bg-transparent px-0 py-0 text-base leading-5 shadow-none focus-visible:ring-0 md:text-base"
              />
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                multiple
                className="hidden"
                onChange={handleDeviceSelection}
              />

              <div className="mt-2 flex items-center justify-between gap-2">
                <Popover open={attachmentMenuOpen} onOpenChange={setAttachmentMenuOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="h-9 w-9 shrink-0"
                      aria-label="Add documents"
                      disabled={isUploading}
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-72 p-3">
                    <div className="space-y-3">
                      <div>
                        <p className="text-sm font-medium">Reference documents</p>
                        <p className="text-xs text-muted-foreground">
                          Upload to this mission or reference confirmed document facts.
                        </p>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        className="w-full justify-start"
                        onClick={handleBrowseDevice}
                        disabled={isUploading}
                      >
                        Upload from this device
                      </Button>

                      <div className="space-y-2">
                        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          From mission documents
                        </p>
                        {activeMissionDocuments.length === 0 ? (
                          <p className="text-xs text-muted-foreground">No documents uploaded to this mission yet.</p>
                        ) : (
                          <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
                            {activeMissionDocuments.map((document) => {
                              const isSelected = selectedDocIds.includes(document.id);
                              const isVerified = document.extraction?.status === "done" && document.extraction.verified;
                              return (
                                <button
                                  key={document.id}
                                  type="button"
                                  onClick={() => addSelectedDocument(document.id)}
                                  className={`w-full rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                                    isSelected ? "bg-muted text-foreground" : "hover:bg-muted/70"
                                  }`}
                                >
                                  <p className="flex items-center justify-between gap-2">
                                    <span className="truncate font-medium">{document.name}</span>
                                    <span className="shrink-0 text-[10px] text-muted-foreground">
                                      {isVerified ? "confirmed" : "unverified"}
                                    </span>
                                  </p>
                                  <p className="truncate text-xs text-muted-foreground">
                                    {document.summary || "No summary yet"}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>

                <div className="flex items-center gap-3">
                  {draft.length > 3500 && (
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {draft.length}/{MAX_CHAT_CHARS}
                    </span>
                  )}
                  {aiStatus && (
                    <span
                      className="text-xs text-muted-foreground"
                      title="Your AI requests today (chat messages, plans, document reads). The count resets daily."
                    >
                      AI today: {aiStatus.usage.used} of {aiStatus.usage.limit}
                    </span>
                  )}
                  <Button onClick={handleSendMessage} className="gap-2" disabled={!canSend}>
                    <Send className="h-4 w-4" />
                    {isSending ? "Sending..." : "Send"}
                  </Button>
                </div>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                Velora is an AI and can be wrong. Check visa, legal, medical and money details with official sources.
              </p>
            </div>
          </div>
        </section>

        <section className="space-y-4 pt-2 xl:mt-auto">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Mission tasks
            </h2>
            <p className="text-sm text-muted-foreground">
              Recorded work items linked to the active mission.
            </p>
          </div>

          <TaskList
            missionId={activeMissionId}
            tasks={activeMissionTasks}
            onChange={(update) =>
              setMissions((cur) => ({
                ...cur,
                [activeMissionId]: { ...cur[activeMissionId], tasks: update(cur[activeMissionId]?.tasks ?? []) },
              }))
            }
          />
        </section>
      </div>

      <aside className="hidden h-fit rounded-2xl bg-muted/20 p-4 xl:sticky xl:top-24 xl:flex xl:flex-col">
        {RemindersSection}
        {RecentActivitySection}
        <h2 className="mb-3 mt-4 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Missions
        </h2>
        <div className="max-h-[calc(100vh-8rem)] overflow-y-auto pr-1">
          {MissionPanel}
        </div>
      </aside>
    </div>
  );
}
