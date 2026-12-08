// Shared between the browser (run controller, chat UI) and the server routes — keep it free of
// runtime imports so either side can pull it in.

export type ContentBlock = Record<string, unknown> & { type: string };
export type ApiMessage = { role: "user" | "assistant"; content: ContentBlock[] };
export type AttachmentRef = { fileId: string; name: string; contentType: string; sizeBytes: number; storagePath: string };

/** A live snapshot of dashboard numbers (manager/admin only) — opaque here, sent to the assistant as-is. */
export type AssistantDashboardData = Record<string, unknown>;

/** SSE events sent by /api/assistant (server → browser). */
export type AssistantSseEvent =
  | { event: "status"; data: { phase: "thinking" | "writing" } }
  | { event: "text"; data: { delta: string } }
  | { event: "tool_start"; data: { id: string; name: string } }
  | { event: "tool_progress"; data: { id: string; name: string; chars: number } }
  | { event: "done"; data: { stopReason: string | null; content: ContentBlock[] } }
  | { event: "error"; data: { message: string } };
