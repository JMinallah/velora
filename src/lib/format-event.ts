import type { Event } from "@/types";
import { formatDisplayDate } from "./dates";

/**
 * Plain-language summary of an audit event (Sharp, Rogers, & Preece:
 * feedback & visibility — users should never have to parse raw JSON payloads).
 */
export function summarizeEvent(event: Pick<Event, "type" | "payload">): string {
  const p = event.payload ?? {};
  const str = (key: string) => (typeof p[key] === "string" ? (p[key] as string) : null);
  const fields = Array.isArray(p.fields) ? (p.fields as string[]) : null;

  switch (event.type) {
    case "mission-created":
      return str("title") ? `Created "${str("title")}"` : "Created mission";
    case "mission-updated":
      return fields?.length ? `Updated ${fields.join(", ")}` : "Updated mission details";
    case "mission-deleted":
      return str("title") ? `Deleted "${str("title")}"` : "Deleted mission";
    case "mission-accepted": {
      const tasks = typeof p.tasks === "number" ? `${p.tasks} tasks` : "plan";
      const phases = typeof p.phases === "number" ? ` across ${p.phases} phases` : "";
      return `Accepted drafted ${tasks}${phases}`;
    }
    case "task-created": {
      const label = str("label");
      const due = formatDisplayDate(str("dueDate"));
      if (label && due) return `Added "${label}" (due ${due})`;
      return label ? `Added "${label}"` : "Added task";
    }
    case "task-updated": {
      if (str("action") === "shift-dates" && typeof p.days === "number") {
        const count = typeof p.modified === "number" ? p.modified : 0;
        return `Shifted ${count} task${count === 1 ? "" : "s"} by ${p.days} day${Math.abs(p.days) === 1 ? "" : "s"}`;
      }
      const label = str("label");
      const changed = fields?.length ? ` (${fields.join(", ")})` : "";
      return label ? `Updated "${label}"${changed}` : `Updated task${changed}`;
    }
    case "task-deleted":
      return str("label") ? `Deleted "${str("label")}"` : "Deleted task";
    case "document-attached":
      return str("name") ? `Uploaded "${str("name")}"` : "Uploaded document";
    case "document-updated":
      return str("name") ? `Updated details for "${str("name")}"` : "Updated document";
    case "document-deleted":
      return str("name") ? `Deleted "${str("name")}"` : "Deleted document";
    case "reminder-created": {
      const title = str("title");
      const due = formatDisplayDate(str("dueAt"));
      return title && due ? `Scheduled "${title}" for ${due}` : title ? `Scheduled "${title}"` : "Scheduled reminder";
    }
    case "reminder-sent": {
      const channels = Array.isArray(p.channels) ? (p.channels as string[]).join(", ") : "";
      return str("title")
        ? `Sent "${str("title")}"${channels ? ` (${channels})` : ""}`
        : "Sent reminder";
    }
    case "reminder-failed":
      return str("title")
        ? `Failed to send "${str("title")}"${str("reason") ? ` — ${str("reason")}` : ""}`
        : "Reminder delivery failed";
    case "reminder-cancelled":
      return str("title") ? `Cancelled "${str("title")}"` : "Cancelled reminder";
    case "action-proposed":
      return str("summary") ?? "Proposed an action for confirmation";
    case "action-rejected":
      return str("summary") ? `Cancelled: ${str("summary")}` : "Cancelled proposed action";
    case "replan-generated":
      return str("summary") ?? "Proposed a re-plan";
    case "replan-accepted":
      return str("reason") ? `Applied re-plan: ${str("reason")}` : "Applied re-plan";
    case "change-undone":
      return str("undid") ? `Undid: ${str("undid")}` : "Undid last change";
    case "change-undo-skipped":
      return str("skipped") ? `Skipped undo for: ${str("skipped")}` : "Skipped conflicted undo";
    default:
      return str("summary") ?? str("title") ?? str("label") ?? "Activity recorded";
  }
}

/** Friendly timestamp for chat messages and activity items. */
export function formatMessageTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
