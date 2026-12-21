/**
 * Agent loop bounds and self-correction (docs/03-AGENT-DESIGN.md §1.2, §3).
 * Uses a scripted fake provider — no LLM, no network. DB-backed tool
 * execution is covered by tests/routes.test.ts and the eval suite.
 */
import { describe, it, expect, vi, afterEach } from "vitest"
import type { LlmProvider, ProviderResponse } from "@/agent/providers/types"
import type { AgentStreamEvent } from "@/agent/loop"

// The loop imports domain modules; stub them so no DB is needed.
vi.mock("@/domain/missions", () => ({
  getMission: vi.fn().mockResolvedValue({
    id: "m1",
    title: "Move to Seoul",
    status: "On track",
    overview: "Relocation",
  }),
}))
vi.mock("@/domain/tasks", () => ({
  listTasks: vi.fn().mockResolvedValue([
    { id: "t1", label: "Book flights", completed: false, dueDate: "2026-09-01", priority: "high", category: "Travel" },
  ]),
  createTask: vi.fn().mockImplementation(async (_u: string, _m: string, input: { label: string }) => ({
    id: "t-new",
    label: input.label,
    dueDate: null,
    completed: false,
  })),
  updateTask: vi.fn(),
  getTask: vi.fn().mockImplementation(async (_u: string, _m: string, taskId: string) =>
    taskId === "t1" ? { id: "t1", label: "Book flights", dueDate: "2026-09-01" } : null
  ),
  deleteTask: vi.fn(),
}))
vi.mock("@/domain/reminders", () => ({ createReminder: vi.fn() }))
vi.mock("@/domain/documents", () => ({
  listDocuments: vi.fn().mockResolvedValue([
    {
      id: "d-verified",
      name: "passport.pdf",
      extraction: {
        status: "done",
        documentType: "passport",
        title: "Republic of Kenya Passport",
        fields: [{ label: "Passport No", value: "AK1234567" }],
        expiryDate: "2032-03-02",
        verified: true,
        extractedAt: "2026-10-01T00:00:00.000Z",
      },
    },
    {
      id: "d-unverified",
      name: "draft-lease.pdf",
      extraction: {
        status: "done",
        documentType: "lease",
        title: "Draft Lease",
        fields: [{ label: "Secret", value: "UNVERIFIED_VALUE" }],
        verified: false,
        extractedAt: "2026-10-01T00:00:00.000Z",
      },
    },
  ]),
}))
vi.mock("@/domain/pendingActions", () => ({
  proposeAction: vi.fn().mockImplementation(async (_u: string, input: { tool: string; summary: string }) => ({
    id: "act-1",
    nonce: "secret-nonce",
    tool: input.tool,
    summary: input.summary,
    status: "pending",
    expiresAt: "2026-10-11T12:10:00.000Z",
  })),
}))

import { buildMissionSnapshot, runAgentTurn } from "@/agent/loop"
import * as tasks from "@/domain/tasks"
import * as missions from "@/domain/missions"

function scriptedProvider(responses: ProviderResponse[]): LlmProvider & { calls: number } {
  const provider = {
    calls: 0,
    async generate() {
      const response = responses[Math.min(provider.calls, responses.length - 1)]
      provider.calls++
      return response
    },
  }
  return provider
}

const base = { userId: "u1", missionId: "m1", userMessage: "hello" }

describe("runAgentTurn", () => {
  it("returns plain text when the model calls no tools", async () => {
    const provider = scriptedProvider([{ text: "Hi there!", toolCalls: [] }])
    const run = await runAgentTurn({ provider, ...base })
    expect(run.reply).toBe("Hi there!")
    expect(run.receipts).toHaveLength(0)
    expect(provider.calls).toBe(1)
  })

  it("executes a valid write tool and returns its receipt", async () => {
    const provider = scriptedProvider([
      { text: "", toolCalls: [{ name: "createTask", args: { label: "Get visa photos" } }] },
      { text: "Done — added the task.", toolCalls: [] },
    ])
    const run = await runAgentTurn({ provider, ...base })
    expect(run.reply).toBe("Done — added the task.")
    expect(run.receipts).toEqual([
      { tool: "createTask", text: 'Created task "Get visa photos"' },
    ])
  })

  it("records which turn and tool call caused each agent change (FR-TRS-2)", async () => {
    const provider = scriptedProvider([
      { text: "", toolCalls: [{ name: "createTask", args: { label: "Get visa photos" } }] },
      { text: "Done.", toolCalls: [] },
    ])
    const run = await runAgentTurn({ provider, ...base, turnId: "turn-42" })
    expect(run.turnId).toBe("turn-42")
    expect(tasks.createTask).toHaveBeenLastCalledWith(
      "u1",
      "m1",
      expect.objectContaining({ label: "Get visa photos", source: "agent" }),
      { actor: "agent", turnId: "turn-42", tool: "createTask", args: { label: "Get visa photos" } }
    )
  })

  it("feeds invalid arguments back to the model for self-correction", async () => {
    const provider = scriptedProvider([
      // label is required — this call is invalid
      { text: "", toolCalls: [{ name: "createTask", args: { wrong: true } }] },
      { text: "", toolCalls: [{ name: "createTask", args: { label: "Fixed label" } }] },
      { text: "Created it.", toolCalls: [] },
    ])
    const run = await runAgentTurn({ provider, ...base })
    expect(run.reply).toBe("Created it.")
    expect(run.receipts.map((r) => r.text)).toEqual(['Created task "Fixed label"'])
  })

  it("rejects unknown tools without crashing", async () => {
    const provider = scriptedProvider([
      { text: "", toolCalls: [{ name: "deleteEverything", args: {} }] },
      { text: "That tool doesn't exist.", toolCalls: [] },
    ])
    const run = await runAgentTurn({ provider, ...base })
    expect(run.reply).toBe("That tool doesn't exist.")
    expect(run.receipts).toHaveLength(0)
  })

  it("forces a final answer after repeated failures instead of looping", async () => {
    const provider = scriptedProvider([
      { text: "", toolCalls: [{ name: "nope1", args: {} }, { name: "nope2", args: {} }, { name: "nope3", args: {} }] },
      { text: "I couldn't complete that.", toolCalls: [] },
    ])
    const run = await runAgentTurn({ provider, ...base })
    expect(run.reply).toBe("I couldn't complete that.")
    // one tool-calling step + one forced-answer call
    expect(provider.calls).toBe(2)
  })

  it("stops at the hard step limit even if the model keeps calling tools", async () => {
    const provider = scriptedProvider([
      { text: "", toolCalls: [{ name: "listTasks", args: {} }] }, // repeats forever
    ])
    const run = await runAgentTurn({ provider, ...base })
    expect(provider.calls).toBeLessThanOrEqual(8)
    expect(run.reply).toMatch(/step/i)
  })

  it("feeds back an updateTask call that changes nothing instead of issuing a receipt", async () => {
    const provider = scriptedProvider([
      { text: "", toolCalls: [{ name: "updateTask", args: { taskId: "t1" } }] },
      { text: "What should I change?", toolCalls: [] },
    ])
    const run = await runAgentTurn({ provider, ...base })
    expect(run.trace).toEqual([{ tool: "updateTask", ok: false }])
    expect(run.receipts).toHaveLength(0)
  })

  it("rejects non-ISO dates from the model", async () => {
    const provider = scriptedProvider([
      { text: "", toolCalls: [{ name: "createTask", args: { label: "Visa", dueDate: "next Friday" } }] },
      { text: "Which date exactly?", toolCalls: [] },
    ])
    const run = await runAgentTurn({ provider, ...base })
    expect(run.trace).toEqual([{ tool: "createTask", ok: false }])
    expect(run.receipts).toHaveLength(0)
  })

  describe("destructive tools (03-AGENT-DESIGN §5)", () => {
    it("only proposes: nothing is deleted, the turn ends, and the model never sees the nonce", async () => {
      const provider = scriptedProvider([
        { text: "", toolCalls: [{ name: "deleteTask", args: { taskId: "t1" } }] },
        { text: "Deleted it!", toolCalls: [] }, // must never be reached
      ])
      const events: AgentStreamEvent[] = []
      const run = await runAgentTurn({ provider, ...base, onEvent: (e) => events.push(e) })

      expect(tasks.deleteTask).not.toHaveBeenCalled()
      expect(provider.calls).toBe(1) // turn ended after the proposal
      expect(run.reply).toMatch(/need your confirmation before deleting anything/)
      expect(run.proposals).toEqual([expect.objectContaining({ id: "act-1", summary: 'Delete task "Book flights" (due 2026-09-01)' })])
      expect(events).toContainEqual({ type: "confirmation", action: expect.objectContaining({ nonce: "secret-nonce" }) })
      expect(run.receipts).toHaveLength(0)
    })

    it("feeds back a proposal for a task that does not exist instead of parking it", async () => {
      const provider = scriptedProvider([
        { text: "", toolCalls: [{ name: "deleteTask", args: { taskId: "nope" } }] },
        { text: "I couldn't find that task.", toolCalls: [] },
      ])
      const run = await runAgentTurn({ provider, ...base })
      expect(run.proposals).toHaveLength(0)
      expect(run.trace).toEqual([{ tool: "deleteTask", ok: false }])
      expect(run.reply).toBe("I couldn't find that task.")
    })
  })

  describe('autonomy "confirm-writes" (FR-TRS-4)', () => {
    it("parks every write as a proposal while read tools still run", async () => {
      const original = await missions.getMission("u1", "m1")
      vi.mocked(missions.getMission).mockResolvedValue({ ...original!, settings: { autonomy: "confirm-writes" } })
      try {
        const provider = scriptedProvider([
          {
            text: "",
            toolCalls: [
              { name: "listTasks", args: {} },
              { name: "createTask", args: { label: "Get visa photos", dueDate: "2026-11-01" } },
              { name: "completeTask", args: { taskId: "t1", completed: true } },
            ],
          },
        ])
        const run = await runAgentTurn({ provider, ...base })
        expect(tasks.createTask).not.toHaveBeenCalledWith("u1", "m1", expect.objectContaining({ label: "Get visa photos" }), expect.anything())
        expect(tasks.updateTask).not.toHaveBeenCalled()
        expect(run.trace).toEqual([
          { tool: "listTasks", ok: true },
          { tool: "createTask", ok: true },
          { tool: "completeTask", ok: true },
        ])
        expect(run.proposals.map((p) => p.summary)).toEqual([
          'Create task "Get visa photos" (due 2026-11-01)',
          'Mark complete: "Book flights"',
        ])
        expect(run.reply).toMatch(/confirmation for these 2 changes/)
      } finally {
        vi.mocked(missions.getMission).mockResolvedValue(original)
      }
    })
  })

  describe("streaming", () => {
    it("streams text and receipts in order, and keeps pre-tool text in the stored reply", async () => {
      let call = 0
      const provider: LlmProvider = {
        generate: async () => ({ text: "", toolCalls: [] }),
        async generateStream({ onText }) {
          call++
          if (call === 1) {
            onText("Let me add that. ")
            return { text: "Let me add that. ", toolCalls: [{ name: "createTask", args: { label: "Book movers" } }] }
          }
          onText("Done — ")
          onText("added it.")
          return { text: "Done — added it.", toolCalls: [] }
        },
      }
      const events: AgentStreamEvent[] = []
      const run = await runAgentTurn({ provider, ...base, onEvent: (e) => events.push(e) })

      expect(events).toEqual([
        { type: "text", delta: "Let me add that. " },
        { type: "receipt", receipt: { tool: "createTask", text: 'Created task "Book movers"' } },
        { type: "text", delta: "Done — " },
        { type: "text", delta: "added it." },
      ])
      // Everything the user saw stream is in the reply that gets stored.
      expect(run.reply).toBe("Let me add that. \n\nDone — added it.")
    })

    it("uses plain generate when no one is listening", async () => {
      const generateStream = vi.fn()
      const provider: LlmProvider = { generate: async () => ({ text: "Hi", toolCalls: [] }), generateStream }
      const run = await runAgentTurn({ provider, ...base })
      expect(run.reply).toBe("Hi")
      expect(generateStream).not.toHaveBeenCalled()
    })
  })

  describe("wall-clock budget", () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it("abandons a model call that hangs past the turn budget, aborting the request", async () => {
      vi.useFakeTimers()
      let signal: AbortSignal | undefined
      const provider: LlmProvider = {
        generate: (input) => {
          signal = input.signal
          return new Promise(() => {}) // never resolves
        },
      }
      const pending = runAgentTurn({ provider, ...base })
      await vi.advanceTimersByTimeAsync(30_001)
      const run = await pending
      expect(run.reply).toMatch(/ran out of time/i)
      expect(signal?.aborted).toBe(true)
    })

    it("keeps receipts from steps that finished before the budget ran out", async () => {
      vi.useFakeTimers()
      let calls = 0
      const provider: LlmProvider = {
        generate: async () => {
          calls++
          if (calls === 1) return { text: "", toolCalls: [{ name: "createTask", args: { label: "Book movers" } }] }
          return new Promise(() => {})
        },
      }
      const pending = runAgentTurn({ provider, ...base })
      await vi.advanceTimersByTimeAsync(30_001)
      const run = await pending
      expect(run.receipts.map((r) => r.text)).toEqual(['Created task "Book movers"'])
      expect(run.reply).toMatch(/actions listed above did complete/i)
    })

    it("aborts cleanly when the caller's signal aborts", async () => {
      const controller = new AbortController()
      controller.abort()
      const provider: LlmProvider = { generate: vi.fn().mockResolvedValue({ text: "never", toolCalls: [] }) }
      const run = await runAgentTurn({ provider, ...base, signal: controller.signal })
      expect(provider.generate).not.toHaveBeenCalled()
      expect(run.reply).toMatch(/ran out of time/i)
    })
  })

  describe("document grounding (FR-DOC-2/3)", () => {
    it("includes only confirmed documents in the mission snapshot", async () => {
      const snapshot = await buildMissionSnapshot("u1", "m1")
      expect(snapshot).toContain("passport.pdf")
      expect(snapshot).toContain("expires 2032-03-02")
      expect(snapshot).not.toContain("UNVERIFIED_VALUE")
      expect(snapshot).not.toContain("draft-lease.pdf")
      expect(snapshot).toContain("1 additional uploaded document(s) have unverified details")
    })

    it("searchDocumentFacts returns only verified extractions and hides unverified fields", async () => {
      const { toolRegistry } = await import("@/agent/tools")
      const res = await toolRegistry.searchDocumentFacts.execute("u1", "m1", { query: "passport" }, { turnId: "t1" })
      const data = res.result as { verifiedCount: number; unverifiedCount: number; documents: { name: string }[] }
      expect(data.verifiedCount).toBe(1)
      expect(data.unverifiedCount).toBe(1)
      expect(data.documents.map((d) => d.name)).toEqual(["passport.pdf"])

      const hidden = await toolRegistry.searchDocumentFacts.execute("u1", "m1", { query: "UNVERIFIED_VALUE" }, { turnId: "t1" })
      expect((hidden.result as { documents: unknown[] }).documents).toEqual([])
    })
  })
})
