import Anthropic from "@anthropic-ai/sdk";

export const runtime = "nodejs";

const MODEL = "claude-opus-5-5";
// Higher than a plain chat history needs — a single user question can take several
// assistant/tool_result round-trips before the model has enough to answer.
const MAX_HISTORY_MESSAGES = 40;
// Keeps a pasted-in snapshot from ballooning the request — the Overview page's own
// numbers are small, so this is generous headroom, not a real-world ceiling.
const MAX_CONTEXT_JSON_CHARS = 20_000;

const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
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
  },
];

const SYSTEM_PROMPT = `You are the dashboard assistant embedded in the "FS & EVS Operations Dashboard" — a Next.js + Firebase dashboard used to run Food Service (FS) and Environmental Services (EVS) operations across the company's facilities.

What you know about the dashboard:
- Roles: Employee, Manager, Admin, each with different page access.
- Facilities currently in the system: IVC (Irvine Valley College), Ardmore, Bullhead City, Eloy, Lubbock, Maricopa, Prescott, and Yuma. Admins can view data for any facility or all of them; managers and employees are scoped to their own facility.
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
Whenever you point the user to a specific page — "go check the Finance page", "you can see that on Scheduling", etc. — write it as a markdown link in exactly that format, e.g. "[Finance](/finance)", using one of the paths above. It renders as a clickable button, so don't also say "click here" or spell out the raw path in prose. Only use these paths; don't invent one.

Live data:
- Each message may be preceded by a "DASHBOARD DATA" block — real, live numbers read straight from what's currently rendered on the signed-in admin's Overview page (staffing counts, spend, labor cost, scheduled hours, for whichever facility scope and time period they currently have selected there, plus the list of known facility ids). Treat it as ground truth for the period/scope it states.
- For a facility or date range NOT already in that block, use the get_facility_period_data tool to look up real spend and labor cost yourself rather than telling the user to go check another page — that's a last resort now, not the default. You can call it more than once (e.g. one call per facility, or one per period) if the question needs several figures.
- Use whatever data you have — provided or fetched — to answer questions, run quick comparisons, and write short reports/summaries when asked (e.g. "summarize this period's numbers" or "how does labor cost compare to spend"). Structure a report with short headers or bullets, lead with the headline number, and always state the period/facility scope the data covers.
- The tool only covers spend and labor cost. For anything else outside the DASHBOARD DATA block (staffing counts, scheduled hours, a specific employee record, KPI/attendance data) for a different scope, say plainly that you don't have that figure and point to the page where they can see it. Never invent a number.

Rules:
- Only answer questions about this dashboard (how to use it, what a page or feature does, where to find something, dashboard terminology), the data provided to you, or about the company as described above (its facilities, departments, and how FS/EVS operations are organized here).
- Do not answer questions unrelated to this dashboard or company — general knowledge, other companies, coding help, personal advice, current events, etc. For those, politely decline and steer the conversation back to the dashboard or the company.
- Do not invent company facts (financials, history, leadership, policies) you were not given above or in the data block — say you don't have that information.
- Keep answers short and practical, like a colleague pointing someone to the right screen — except when explicitly asked for a report or summary, where a short structured write-up is appropriate.`;

// A message is either plain text (ordinary chat turns) or, after a tool round-trip, the raw
// content-block array the SDK itself produced/consumes (tool_use / tool_result) — the client
// round-trips that shape unchanged, so we only validate the outer envelope, not every block.
type ApiMessage = { role: "user" | "assistant"; content: string | Record<string, unknown>[] };

function isApiMessage(value: unknown): value is ApiMessage {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.role !== "user" && v.role !== "assistant") return false;
  return typeof v.content === "string" ? v.content.length > 0 : Array.isArray(v.content);
}

export async function POST(request: Request) {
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
  if (!Array.isArray(rawHistory) || !rawHistory.every(isApiMessage) || rawHistory.length === 0) {
    return Response.json({ error: "Expected a non-empty history array of { role, content }." }, { status: 400 });
  }

  const history = rawHistory.slice(-MAX_HISTORY_MESSAGES) as Anthropic.Beta.BetaMessageParam[];

  // The caller (AssistantWidget) sends a JSON snapshot of the dashboard numbers it already
  // has loaded — we don't fetch anything server-side, so this is the only live data in play.
  // It's our own app's data, not user-authored text, but we still bound its size and fall back
  // cleanly if it's malformed rather than letting a bad payload break the request.
  const rawContext = (body as { context?: unknown })?.context;
  let contextBlock = "";
  if (rawContext !== undefined && rawContext !== null) {
    try {
      const json = JSON.stringify(rawContext).slice(0, MAX_CONTEXT_JSON_CHARS);
      contextBlock = `\n\nDASHBOARD DATA (live, read from the signed-in admin's current Overview page):\n${json}`;
    } catch {
      // Malformed/non-serializable context — proceed without it rather than failing the request.
    }
  }

  try {
    const client = new Anthropic();
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT + contextBlock,
      output_config: { effort: "medium" },
      // The system prompt embeds live dashboard data (and we just changed its wording too), so
      // it can legitimately differ from one request to the next within the same conversation.
      // A thinking block's signature is bound to the exact system prompt that produced it, so
      // without this a later turn in the same chat 400s instead of just dropping the stale block.
      thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      betas: ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"],
      fallbacks: "default",
      tools: TOOLS,
      messages: history,
    });

    if (response.stop_reason === "tool_use") {
      const toolCalls = response.content
        .filter((block): block is Anthropic.Beta.BetaToolUseBlock => block.type === "tool_use")
        .map((block) => ({ id: block.id, name: block.name, input: block.input }));
      return Response.json({ toolCalls, assistantContent: response.content });
    }

    const textBlock = response.content.find((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text");
    const reply = textBlock?.text ?? "I don't have a response for that.";

    return Response.json({ reply, assistantContent: response.content });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return Response.json({ error: "The assistant's API key was rejected — check ANTHROPIC_API_KEY." }, { status: 503 });
    }
    if (err instanceof Anthropic.RateLimitError) {
      return Response.json({ error: "The assistant is getting a lot of requests right now — try again shortly." }, { status: 429 });
    }
    if (err instanceof Anthropic.APIError) {
      return Response.json({ error: `Assistant error: ${err.message}` }, { status: 502 });
    }
    return Response.json({ error: "Something went wrong talking to the assistant." }, { status: 500 });
  }
}
