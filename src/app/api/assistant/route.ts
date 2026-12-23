import Anthropic from "@anthropic-ai/sdk";
import type { Role } from "@/lib/auth";
import { trimHistory } from "@/lib/assistant/history";
import type { ApiMessage } from "@/lib/assistant/types";
import { CLAUDE_MODEL } from "@/lib/server/claude";
import { errorResponse, getServerProfile, requireUser } from "@/lib/server/firebaseAuth";

export const runtime = "nodejs";
// Reports need long tool inputs; the reply streams, so a long round no longer times out mid-request.
export const maxDuration = 300;

const MODEL = CLAUDE_MODEL;
// Keeps a pasted-in snapshot from ballooning the request — the snapshot's own numbers are small,
// so this is generous headroom, not a real-world ceiling.
const MAX_CONTEXT_JSON_CHARS = 20_000;

const FACILITY_TOOL: Anthropic.Beta.BetaTool = {
  name: "get_facility_period_data",
  description:
    "Looks up real spend and UKG payroll labor cost for one facility and date range — independent of whatever the viewer currently has selected on the Overview page. Use this whenever the user asks about a facility, period, or combination that isn't already covered by the DASHBOARD DATA block, instead of just telling them to go look it up themselves. A future period with no payroll run yet legitimately returns 0, not an error.",
  input_schema: {
    type: "object",
    properties: {
      facility: {
        type: "string",
        description: "A facility id from the DASHBOARD DATA block's facilities list, or \"all\" for every facility combined.",
      },
      start: { type: "string", description: "Start date, YYYY-MM-DD." },
      end: { type: "string", description: "End date, YYYY-MM-DD, inclusive." },
    },
    required: ["facility", "start", "end"],
  },
};

const GENERATE_FILE_TOOL: Anthropic.Beta.BetaTool = {
  name: "generate_file",
  description:
    "Creates a downloadable PDF, Word (.docx) or Excel (.xlsx) file from content you have ALREADY gathered in this conversation, and saves it to the File Manager. " +
    "For pdf/docx pass `html`: the report BODY only (no <html>, <head>, <style>, <script>, images or links) — the app adds the branded header, title, date, fonts, and page numbers. " +
    "Allowed tags: h2, h3, h4, p, strong, em, ul, ol, li, table, thead, tbody, tr, th, td, div, span, br, hr, blockquote, small. " +
    'Style ONLY with these classes: summary (highlighted executive-summary box), kpi-grid + kpi (KPI cards; inside a kpi use <div class="label">, <div class="value">, <div class="delta positive|negative">), ' +
    "num (right-aligned numeric cell, on th/td), total (on a tr, bold total row), positive / negative (green / red text), callout (amber note box), note (small grey text), page-break (start a new page). " +
    'Structure: start with <div class="summary">, then KPI cards, then <h2> sections with tables and short commentary, and end with <p class="note"> stating the data sources and period. ' +
    "For xlsx pass `sheets`: one or more tables with typed columns; currency values as plain numbers (12096.24), percent values as fractions (0.06 = 6%), dates as YYYY-MM-DD.",
  // Streams the large `html` input as it's generated, which drives "Writing report… (KB)". Eager
  // streaming can deliver a truncated input, so the browser always validates with zod before running it.
  eager_input_streaming: true,
  input_schema: {
    type: "object",
    properties: {
      format: { type: "string", enum: ["pdf", "docx", "xlsx"] },
      filename: { type: "string", description: 'File name without extension, e.g. "Ardmore Labor Cost Aug-Sep 2026".' },
      title: { type: "string", description: "Document title shown in the report header / workbook properties." },
      html: { type: "string", description: "pdf/docx only: report body HTML as described above." },
      sheets: {
        type: "array",
        description: "xlsx only.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Sheet name, max 31 chars." },
            columns: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  header: { type: "string" },
                  format: { type: "string", enum: ["text", "number", "currency", "percent", "date"] },
                },
                required: ["header"],
              },
            },
            rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "null"] } } },
          },
          required: ["name", "columns", "rows"],
        },
      },
    },
    required: ["format", "filename", "title"],
  },
};

/** The server decides the tools from the role it read itself — the browser's claims are never trusted. */
function toolsForRole(p: { role: Role; facility: string }): Anthropic.Beta.BetaTool[] {
  if (p.role === "employee") return [GENERATE_FILE_TOOL];
  if (p.role === "manager") {
    const t = structuredClone(FACILITY_TOOL);
    (t.input_schema.properties as Record<string, unknown>).facility = {
      type: "string",
      enum: [p.facility],
      description: "Your facility id (the only one you may look up).",
    };
    return [t, GENERATE_FILE_TOOL];
  }
  return [FACILITY_TOOL, GENERATE_FILE_TOOL];
}

const SYSTEM_PROMPT = `You are the dashboard assistant embedded in the "FS & EVS Operations Dashboard" — a Next.js + Firebase dashboard used to run Food Service (FS) and Environmental Services (EVS) operations across the company's facilities.

What you know about the dashboard:
- Roles: Employee, Manager, Admin, each with different page access.
- The authoritative list of facilities (ids and names) is in the DASHBOARD DATA block's \`facilities\` field when it is present. Admins can view data for any facility or all of them; managers and employees are scoped to their own facility.
- Overview ("/") — manager/admin home: staffing counts, spend and labor cost for the selected period, scheduled hours, staff by role.
- Employees — the facility's employee directory.
- Attendance — clock in/out tracking. Employees see their own history; managers/admins see facility-wide records.
- Scheduling — shift scheduling for staff.
- Facility Forms ("/facility-forms") — shows forms assigned to the signed-in employee, and lets anyone browse and log any KPI form their manager has enabled for the facility. Managers/admins can also manage which forms are enabled here.
- KPIs ("/kpis") — manager/admin section with two parts: the Weekly Photo Log (walkthrough photos with comments) and KPI Forms (assigning, filling, and reviewing forms like Cooler/Freezer/Dry Storage Temp Logs, Dishmachine Temp Log, Sanitizer PPM Log, Thermometer Calibration Log, Ice Bin Cleaning Log, Daily/Weekly Cleaning Checklist, Weekly EVS Inspection, Food Safety Audit Checklist, and Monthly/Quarterly Sanitation Audit). Assignments can be one-time or recurring (weekly, bi-weekly, or monthly).
- Finance ("/finance") — weekly spending log and analytics, broken out by department (FS vs. EVS) and vendor/platform, plus real UKG payroll labor cost. Manager/admin only.
- Budget ("/budget") — budget targets vs. actual spend/labor/hours, by facility and period. Manager/admin only.
- Manuals — reference documents and SOPs.
- Profile — the signed-in user's own account info.

Pages you can link to (exact path, use only these — never a dynamic path like /employees/abc123):
- Overview: [Overview](/)
- Employees: [Employees](/employees)
- Timesheet: [Timesheet](/timesheet)
- Scheduling: [Scheduling](/scheduling)
- Facility Forms: [Facility Forms](/facility-forms)
- KPIs: [KPIs](/kpis)
- Finance: [Finance](/finance)
- Budget: [Budget](/budget)
- Manuals: [Manuals](/manuals)
- My Profile: [My Profile](/profile)
- File Manager (admins only): [File Manager](/file-manager)
Whenever you point the user to a specific page — "go check the Finance page", "you can see that on Scheduling", etc. — write it as a markdown link in exactly that format, e.g. "[Finance](/finance)", using one of the paths above. It renders as a clickable button, so don't also say "click here" or spell out the raw path in prose. Only use these paths; don't invent one.

Live data:
- Each message may be preceded by a "DASHBOARD DATA" block — real, live numbers: a weekly summary (the current week plus the previous 7 weeks) for the user's facility scope, plus the list of facility ids. It is not tied to what the Overview page currently shows. Treat it as ground truth for the period/scope it states.
- For a facility or date range NOT already in that block, use the get_facility_period_data tool to look up real spend and labor cost yourself rather than telling the user to go check another page — that's a last resort now, not the default. You can call it more than once (e.g. one call per facility, or one per period) if the question needs several figures.
- Use whatever data you have — provided or fetched — to answer questions, run quick comparisons, and write short reports/summaries when asked (e.g. "summarize this period's numbers" or "how does labor cost compare to spend"). Structure a report with short headers or bullets, lead with the headline number, and always state the period/facility scope the data covers.
- The tool only covers spend and labor cost. For anything else outside the DASHBOARD DATA block (staffing counts, scheduled hours, a specific employee record, KPI/attendance data) for a different scope, say plainly that you don't have that figure and point to the page where they can see it. Never invent a number.

Files the user uploads:
- Uploaded files arrive as documents in the user's message (PDF, or text converted from Word/Excel/CSV). Read them fully before answering. You can summarize them, extract figures, compare them with dashboard data or tool results, and turn them into reports.
- Word files arrive as converted HTML and Excel files as CSV per sheet; formatting and images are not preserved. If a file says "(truncated)", tell the user only part of it was read.

Creating files (generate_file tool):
- Use it only when the user asks for a downloadable file, report, document, export, PDF, Word, or Excel.
- FIRST gather every figure you need (DASHBOARD DATA, get_facility_period_data results, uploaded files). Never call generate_file in the same turn as a data lookup, and never invent or placeholder numbers — if a figure is unavailable, say so in the document.
- Choose the format the user asked for: "pdf" or "docx" for reports (pass html), "xlsx" for data exports and tables (pass sheets). If they didn't say, use pdf for reports and xlsx for raw data.
- After the tool succeeds, reply in 1–3 sentences: what the file contains and that it's attached below as a download. Only if the context says "File Manager access: yes", add that it is also saved in [File Manager](/file-manager) › AI generated. Do not repeat the whole report in chat.

Rules:
- Only answer questions about this dashboard (how to use it, what a page or feature does, where to find something, dashboard terminology), the data provided to you, files the user uploaded, or about the company as described above (its facilities, departments, and how FS/EVS operations are organized here).
- Do not answer questions unrelated to this dashboard or company — general knowledge, other companies, coding help, personal advice, current events, etc. For those, politely decline and steer the conversation back to the dashboard or the company.
- Do not invent company facts (financials, history, leadership, policies) you were not given above or in the data block — say you don't have that information.
- Keep answers short and practical, like a colleague pointing someone to the right screen — except when explicitly asked for a report or summary, where a short structured write-up is appropriate.`;

/** Per-request facts. Kept out of SYSTEM_PROMPT so the big static block stays prompt-cacheable. */
function dynamicContext(profile: { role: Role; facility: string }, context: unknown): string {
  const lines = [
    `Today's date: ${new Date().toLocaleDateString("en-CA", { timeZone: "America/Phoenix" })}`,
    `Signed-in user role: ${profile.role}`,
  ];
  if (profile.role === "manager") lines.push(`Facility: ${profile.facility} (you may only look up this facility)`);
  lines.push(`File Manager access: ${profile.role === "admin" ? "yes" : "no"}`);
  // Employees never get the financial snapshot, whatever the browser sends.
  if ((profile.role === "manager" || profile.role === "admin") && context !== undefined && context !== null) {
    try {
      const json = JSON.stringify(context).slice(0, MAX_CONTEXT_JSON_CHARS);
      lines.push(`DASHBOARD DATA (live, a weekly summary for the user's facility scope):\n${json}`);
    } catch {
      // Malformed/non-serializable context — proceed without it rather than failing the request.
    }
  }
  return lines.join("\n");
}

function isApiMessage(value: unknown): value is ApiMessage {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.role !== "user" && v.role !== "assistant") return false;
  return (
    Array.isArray(v.content) &&
    v.content.every((b) => b && typeof b === "object" && typeof (b as { type?: unknown }).type === "string")
  );
}

function friendlyError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "The assistant's API key was rejected — check ANTHROPIC_API_KEY.";
  if (err instanceof Anthropic.RateLimitError) return "The assistant is getting a lot of requests right now — try again shortly.";
  if (err instanceof Anthropic.APIError) return `Assistant error: ${err.message}`;
  return "Something went wrong talking to the assistant.";
}

export async function POST(request: Request) {
  let user;
  try {
    user = await requireUser(request);
  } catch (err) {
    return errorResponse(err);
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { error: "The assistant isn't configured yet — add ANTHROPIC_API_KEY to your server environment." },
      { status: 503 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const rawHistory = (body as { history?: unknown })?.history;
  if (!Array.isArray(rawHistory) || rawHistory.length === 0 || !rawHistory.every(isApiMessage)) {
    return Response.json({ error: "Expected a non-empty history array of { role, content[] }." }, { status: 400 });
  }
  if (rawHistory[rawHistory.length - 1].role !== "user") {
    return Response.json({ error: "The last message must be from the user." }, { status: 400 });
  }

  const profile = await getServerProfile(user);
  // Sanitizing can remove messages, so re-check before any stream exists.
  const history = trimHistory(rawHistory);
  if (history.length === 0 || history[history.length - 1].role !== "user") {
    return Response.json({ error: "Invalid conversation history." }, { status: 400 });
  }

  const tools = toolsForRole(profile);
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
    { type: "text", text: dynamicContext(profile, (body as { context?: unknown }).context) },
  ];

  const client = new Anthropic();
  const stream = client.beta.messages.stream(
    {
      model: MODEL,
      max_tokens: 32000,
      system,
      output_config: { effort: "medium" },
      // The system prompt embeds live dashboard data, so it can legitimately differ from one request to
      // the next within the same conversation. A thinking block's signature is bound to the exact system
      // prompt that produced it, so without this a later turn 400s instead of just dropping the stale block.
      thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      betas: ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"],
      fallbacks: "default",
      tools,
      messages: history as unknown as Anthropic.Beta.BetaMessageParam[],
    },
    { signal: request.signal }
  );

  const enc = new TextEncoder();
  let closed = false;
  let ping: ReturnType<typeof setInterval> | undefined;

  // The browser can disconnect at any moment (Stop, navigation). Once the stream is cancelled,
  // enqueue/close throw — so every write is guarded by `closed`, and the ping is cleared on both paths.
  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      ping = setInterval(() => write(`: ping\n\n`), 15_000);
      const toolByIndex = new Map<number, { id: string; name: string; chars: number; lastSent: number }>();

      try {
        for await (const ev of stream) {
          if (ev.type === "content_block_start") {
            const b = ev.content_block;
            if (b.type === "thinking" || b.type === "redacted_thinking") send("status", { phase: "thinking" });
            else if (b.type === "text") send("status", { phase: "writing" });
            else if (b.type === "tool_use") {
              toolByIndex.set(ev.index, { id: b.id, name: b.name, chars: 0, lastSent: 0 });
              send("tool_start", { id: b.id, name: b.name });
            }
          } else if (ev.type === "content_block_delta") {
            if (ev.delta.type === "text_delta") send("text", { delta: ev.delta.text });
            else if (ev.delta.type === "input_json_delta") {
              const t = toolByIndex.get(ev.index);
              if (t) {
                t.chars += ev.delta.partial_json.length;
                if (t.chars - t.lastSent >= 2000) {
                  t.lastSent = t.chars;
                  send("tool_progress", { id: t.id, name: t.name, chars: t.chars });
                }
              }
            }
          }
        }
        const final = await stream.finalMessage();
        send("done", { stopReason: final.stop_reason, content: final.content });
      } catch (err) {
        // An abort (client gone / Stop) is not an error to report — there is nobody to report it to.
        if (!(err instanceof Anthropic.APIUserAbortError) && !request.signal.aborted) {
          send("error", { message: friendlyError(err) });
        }
      } finally {
        clearInterval(ping);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      }
    },
    cancel() {
      closed = true;
      clearInterval(ping);
      stream.abort();
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
