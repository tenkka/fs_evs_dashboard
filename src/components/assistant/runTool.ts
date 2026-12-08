"use client";

import type { Persona, Role } from "@/lib/auth";
import { getFacilityPeriodData } from "@/lib/assistantTools";
import { authedFetch } from "@/lib/authedFetch";
import { saveGeneratedFile, toAttachmentRef } from "@/lib/fileManager";
import { GENERATED_CONTENT_TYPES, parseGenerateFileInput } from "@/lib/assistant/fileSchemas";
import type { AssistantDashboardData, AttachmentRef, ContentBlock } from "@/lib/assistant/types";
import type { RunPhase, RunStep } from "./AssistantRunProvider";
import { RENDER_LABELS, WRITING_REPORT_LABEL, createdLabel, lookupLabel } from "./toolLabels";

// Browser-side tool execution (§10.3). The server already offers tools by role; this is the second
// layer, so a forged tool_use still can't run a tool the role may not use. Never throws.

export type ToolContext = {
  chatId: string;
  persona: Persona;
  context: AssistantDashboardData | undefined;
  signal: AbortSignal;
  /** Steps are keyed by the tool_use id: the step shown at tool_start is the one this run updates. */
  upsertStep: (step: RunStep) => void;
  setStatus: (phase: RunPhase, label: string) => void;
};

export type ToolResult = { id: string; content: string; isError: boolean; attachments: AttachmentRef[] };

const ALLOWED_TOOLS: Record<Role, string[]> = {
  employee: ["generate_file"],
  manager: ["get_facility_period_data", "generate_file"],
  admin: ["get_facility_period_data", "generate_file"],
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The label a step starts with at tool_start, before its input is known. */
export function initialStepLabel(name: string): string {
  return name === "generate_file" ? WRITING_REPORT_LABEL : "Using a tool…";
}

function errorResult(id: string, message: string): ToolResult {
  return { id, content: JSON.stringify({ error: message }), isError: true, attachments: [] };
}

export async function runTool(toolUse: ContentBlock, ctx: ToolContext): Promise<ToolResult> {
  const id = String(toolUse.id ?? "");
  const name = String(toolUse.name ?? "");
  const input = (toolUse.input && typeof toolUse.input === "object" ? toolUse.input : {}) as Record<string, unknown>;
  let label = initialStepLabel(name);
  const step = (state: RunStep["state"], nextLabel: string = label) => {
    label = nextLabel;
    ctx.upsertStep({ id, label, state });
  };

  try {
    // 1. Role check.
    if (!ALLOWED_TOOLS[ctx.persona.role].includes(name)) {
      step("error");
      return errorResult(id, `Tool "${name}" is not available for your role.`);
    }

    // 2. get_facility_period_data
    if (name === "get_facility_period_data") {
      // A manager is always forced to their own facility, whatever the model asked for.
      const facility = ctx.persona.role === "manager" ? ctx.persona.facility : String(input.facility ?? "");
      const start = String(input.start ?? "");
      const end = String(input.end ?? "");
      if (!facility || !DATE_RE.test(start) || !DATE_RE.test(end)) {
        step("error");
        return errorResult(id, "facility, start and end (YYYY-MM-DD) are required.");
      }
      step("running", lookupLabel(facility, start, end, ctx.context));
      ctx.setStatus("tool", label);
      const result = await getFacilityPeriodData(facility, start, end);
      step("done");
      return { id, content: JSON.stringify(result), isError: false, attachments: [] };
    }

    // 3. generate_file
    if (name === "generate_file") {
      // Eager input streaming can deliver a truncated input — always validate before running.
      const parsed = parseGenerateFileInput(input);
      if (!parsed.success) {
        step("error");
        return errorResult(id, `INVALID_INPUT: ${parsed.issues}. Fix the input and call generate_file again.`);
      }
      const data = parsed.data;
      step("running", RENDER_LABELS[data.format]);
      ctx.setStatus("generating_file", label);

      const res = await authedFetch("/api/files/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: data, preparedFor: ctx.persona.name }),
        signal: ctx.signal,
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? "Couldn't create the file.");
      }
      const blob = await res.blob();

      ctx.setStatus("saving_file", "Saving file…");
      const fileName = `${data.filename}.${data.format}`;
      const file = await saveGeneratedFile(
        blob,
        { name: fileName, contentType: GENERATED_CONTENT_TYPES[data.format], chatId: ctx.chatId },
        ctx.persona
      );
      step("done", createdLabel(file.name));
      return {
        id,
        content: JSON.stringify({
          ok: true,
          fileId: file.id,
          filename: file.name,
          format: data.format,
          sizeBytes: file.sizeBytes,
          savedTo: "File Manager › AI generated",
        }),
        isError: false,
        attachments: [toAttachmentRef(file)],
      };
    }

    step("error");
    return errorResult(id, `Unknown tool "${name}".`);
  } catch (e) {
    // 4. Any error becomes an is_error tool_result the model can react to.
    step("error");
    return errorResult(id, e instanceof Error && e.message ? e.message : "The tool failed.");
  }
}
