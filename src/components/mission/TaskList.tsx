"use client";

import { useState } from "react";
import { Lock, Pencil, Trash2 } from "lucide-react";
import type { TaskRecord } from "@/domain/collections";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api-client";
import { OriginBadge } from "@/components/OriginBadge";
import { formatDisplayDate, toDateInputValue } from "@/lib/dates";

type Priority = "low" | "medium" | "high";
const PRIORITIES: Priority[] = ["low", "medium", "high"];

const selectClass = "h-8 rounded-lg border border-input bg-background px-2.5 text-sm";

/**
 * A mission's tasks with full manual CRUD (docs/06-DELIVERY-PLAN.md 2.5-6):
 * add, complete/reopen, edit, delete. Groups by phase when tasks come from a
 * phased plan, and keeps the server's chronological order (append on create).
 */
export function TaskList({
  missionId,
  tasks,
  onChange,
}: {
  missionId: string;
  tasks: TaskRecord[];
  onChange: (update: (tasks: TaskRecord[]) => TaskRecord[]) => void;
}) {
  const [error, setError] = useState<string | null>(null);

  const replaceTask = (task: TaskRecord) => onChange((cur) => cur.map((t) => (t.id === task.id ? task : t)));

  // Preserve chronological phase order when any task belongs to a phase.
  const hasPhases = tasks.some((t) => Boolean(t.phase));
  const groups: { phase: string | null; items: TaskRecord[] }[] = [];
  if (hasPhases) {
    const byPhase = new Map<string, TaskRecord[]>();
    for (const task of tasks) {
      const name = task.phase || "Other tasks";
      const list = byPhase.get(name);
      if (list) list.push(task);
      else byPhase.set(name, [task]);
    }
    for (const [phase, items] of byPhase.entries()) {
      groups.push({ phase, items });
    }
  } else {
    groups.push({ phase: null, items: tasks });
  }

  return (
    <div className="space-y-4">
      <NewTaskForm missionId={missionId} onCreated={(task) => onChange((cur) => [...cur, task])} />

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {tasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tasks yet.</p>
      ) : (
        <ul className="space-y-3" aria-label="Tasks">
          {groups.map((group) => {
            const doneCount = group.items.filter((t) => t.completed).length;
            return (
              <li key={group.phase ?? "all"} className="space-y-3">
                {group.phase && (
                  <div className="flex items-center justify-between border-b border-border/60 pb-1 pt-2 first:pt-0">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {group.phase}
                    </h3>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {doneCount}/{group.items.length} done
                    </span>
                  </div>
                )}
                <ul className="space-y-3">
                  {group.items.map((task) => (
                    <TaskRow
                      key={task.id}
                      missionId={missionId}
                      task={task}
                      allTasks={tasks}
                      onUpdated={replaceTask}
                      onDeleted={() => onChange((cur) => cur.filter((t) => t.id !== task.id))}
                      onError={setError}
                    />
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function NewTaskForm({ missionId, onCreated }: { missionId: string; onCreated: (task: TaskRecord) => void }) {
  const [label, setLabel] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [dueDate, setDueDate] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!label.trim()) return;
    setIsSaving(true);
    setError(null);
    try {
      const task = await apiFetch<TaskRecord>(`/api/missions/${missionId}/tasks`, {
        method: "POST",
        body: { label: label.trim(), category: "General", priority, dueDate: dueDate || null },
      });
      onCreated(task);
      setLabel("");
      setDueDate("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the task");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} aria-label="Add task" className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="New task"
          aria-label="New task"
          maxLength={300}
          className="min-w-48 flex-1"
        />
        <Input
          type="date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
          aria-label="Due date"
          className="w-auto"
        />
        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value as Priority)}
          aria-label="Priority"
          className={selectClass}
        >
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {p[0].toUpperCase() + p.slice(1)}
            </option>
          ))}
        </select>
        <Button type="submit" disabled={isSaving || !label.trim()}>
          {isSaving ? "Adding..." : "Add"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function TaskRow({
  missionId,
  task,
  allTasks,
  onUpdated,
  onDeleted,
  onError,
}: {
  missionId: string;
  task: TaskRecord;
  allTasks: TaskRecord[];
  onUpdated: (task: TaskRecord) => void;
  onDeleted: () => void;
  onError: (message: string | null) => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "confirm-delete">("view");
  const [isBusy, setIsBusy] = useState(false);
  const taskUrl = `/api/missions/${missionId}/tasks/${task.id}`;
  const due = formatDisplayDate(task.dueDate);
  const meta = [task.category, task.priority].filter(Boolean).join(" · ");
  const prerequisites = (task.dependsOn ?? [])
    .map((id) => allTasks.find((t) => t.id === id))
    .filter((t): t is TaskRecord => Boolean(t));
  const waitingOn = task.completed ? [] : prerequisites.filter((t) => !t.completed);

  const run = async (action: () => Promise<void>, failure: string) => {
    setIsBusy(true);
    onError(null);
    try {
      await action();
    } catch (err) {
      onError(err instanceof Error ? err.message : failure);
    } finally {
      setIsBusy(false);
    }
  };

  // Optimistic: the checkbox flips immediately and reverts if the save fails.
  const toggleCompleted = (completed: boolean) => {
    onUpdated({ ...task, completed });
    return run(async () => {
      try {
        onUpdated(await apiFetch<TaskRecord>(taskUrl, { method: "PATCH", body: { completed } }));
      } catch (err) {
        onUpdated(task);
        throw err;
      }
    }, "Could not update the task");
  };

  const deleteTask = () =>
    run(async () => {
      await apiFetch(taskUrl, { method: "DELETE" });
      onDeleted();
    }, "Could not delete the task");

  if (mode === "edit") {
    return (
      <li>
        <TaskEditForm
          task={task}
          otherTasks={allTasks.filter((t) => t.id !== task.id)}
          taskUrl={taskUrl}
          onCancel={() => setMode("view")}
          onSaved={(updated) => {
            onUpdated(updated);
            setMode("view");
          }}
        />
      </li>
    );
  }

  return (
    <li className="flex items-start gap-3">
      <Checkbox
        className="mt-1"
        checked={Boolean(task.completed)}
        disabled={isBusy}
        aria-label={`Done: ${task.label}`}
        onCheckedChange={(checked) => toggleCompleted(checked === true)}
      />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-1.5">
          <span className={`font-medium ${task.completed ? "text-muted-foreground line-through" : ""}`}>{task.label}</span>
          {task.source === "agent" && <OriginBadge origin="agent" title="Added by Velora" />}
        </p>
        <p className="text-sm text-muted-foreground">
          {meta}
          {due && <> · Due {due}</>}
        </p>
        {task.rationale && !task.completed && (
          <p className="text-xs text-muted-foreground">Why: {task.rationale}</p>
        )}
        {waitingOn.length > 0 ? (
          <p className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
            <Lock className="size-3" aria-hidden /> Waiting on: {waitingOn.map((t) => t.label).join(", ")}
          </p>
        ) : (
          prerequisites.length > 0 && (
            <p className="text-xs text-muted-foreground">After: {prerequisites.map((t) => t.label).join(", ")}</p>
          )
        )}
      </div>
      {mode === "confirm-delete" ? (
        <div className="flex shrink-0 items-center gap-1 text-sm">
          <span>Delete?</span>
          <Button size="sm" variant="destructive" onClick={deleteTask} disabled={isBusy}>
            Delete
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setMode("view")} disabled={isBusy}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex shrink-0 gap-1">
          <Button variant="ghost" size="icon-sm" aria-label={`Edit "${task.label}"`} onClick={() => setMode("edit")}>
            <Pencil />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Delete "${task.label}"`}
            onClick={() => setMode("confirm-delete")}
          >
            <Trash2 />
          </Button>
        </div>
      )}
    </li>
  );
}

function TaskEditForm({
  task,
  otherTasks,
  taskUrl,
  onCancel,
  onSaved,
}: {
  task: TaskRecord;
  otherTasks: TaskRecord[];
  taskUrl: string;
  onCancel: () => void;
  onSaved: (task: TaskRecord) => void;
}) {
  const [label, setLabel] = useState(task.label);
  const [category, setCategory] = useState(task.category ?? "");
  const [dueDate, setDueDate] = useState(toDateInputValue(task.dueDate));
  const [priority, setPriority] = useState<Priority>(task.priority ?? "medium");
  const [dependsOn, setDependsOn] = useState<string[]>(task.dependsOn ?? []);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!label.trim()) return;
    setIsSaving(true);
    setError(null);
    try {
      const updated = await apiFetch<TaskRecord>(taskUrl, {
        method: "PATCH",
        body: { label: label.trim(), category: category.trim() || "General", dueDate: dueDate || null, priority, dependsOn },
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the task");
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} aria-label={`Edit "${task.label}"`} className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap gap-2">
        <Input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          aria-label="Task"
          maxLength={300}
          className="min-w-48 flex-1"
          required
        />
        <Input
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Category"
          placeholder="Category"
          maxLength={100}
          className="w-36"
        />
        <Input
          type="date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
          aria-label="Due date"
          className="w-auto"
        />
        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value as Priority)}
          aria-label="Priority"
          className={selectClass}
        >
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {p[0].toUpperCase() + p.slice(1)}
            </option>
          ))}
        </select>
      </div>
      {otherTasks.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-muted-foreground">Must be done first</legend>
          <div className="flex max-h-32 flex-col gap-1 overflow-y-auto">
            {otherTasks.map((other) => (
              <label key={other.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={dependsOn.includes(other.id)}
                  onCheckedChange={(checked) =>
                    setDependsOn((cur) => (checked === true ? [...cur, other.id] : cur.filter((id) => id !== other.id)))
                  }
                />
                {other.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={isSaving || !label.trim()}>
          {isSaving ? "Saving..." : "Save task"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={isSaving}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
