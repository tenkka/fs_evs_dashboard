import { getUkgConfig, getUkgAccessToken, ukgGet, resolveEmployeeDirectory, mapWithConcurrency, UkgApiError, cacheGet, cacheSet } from "@/lib/ukg";

export const runtime = "nodejs";

type RawPayroll = { id: number | string; name?: string; pay_date?: string; start_date?: string; end_date?: string; status?: string };
type RawPayStatementSummary = { id: number | string; employee?: { account_id?: number | string } };
type RawAmountLine = { ee_amount?: number };
type RawPayStatementDetail = { earnings?: RawAmountLine[] };

export type LaborCostBreakdownEntry = {
  employeeCode: string;
  employeeName: string;
  payrollId: string;
  payrollName: string;
  payDate: string;
  periodStart: string;
  periodEnd: string;
  grossPay: number;
};

const sumAmounts = (lines: RawAmountLine[] | undefined): number =>
  (lines ?? []).reduce((sum, line) => sum + (typeof line.ee_amount === "number" ? line.ee_amount : 0), 0);

/**
 * Actual labor cost (gross pay) for a set of employees over a date range — scoped by which
 * payrolls were actually PAID inside that range (each payroll's own pay_date, i.e. the check
 * date employees were paid, not its earlier worked period), counted at full gross pay with no
 * proration. This matches how the number is actually read: "how much went out the door for
 * payroll in this window." Also returns a per-employee, per-payroll breakdown so a UI can drill
 * into exactly what made up the total.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const codesParam = searchParams.get("codes");
  const startDate = searchParams.get("start");
  const endDate = searchParams.get("end");

  if (!codesParam || !startDate || !endDate) {
    return Response.json({ error: "Missing codes/start/end query parameters." }, { status: 400 });
  }
  const codes = codesParam.split(",").filter(Boolean);
  if (codes.length === 0) {
    return Response.json({ laborCost: 0, breakdown: [] });
  }

  const config = getUkgConfig();
  if (!config) {
    return Response.json(
      {
        error:
          "UKG isn't configured yet — add UKG_HOSTNAME, UKG_COMPANY_ID, UKG_CLIENT_ID, and UKG_CLIENT_SECRET to your server environment.",
      },
      { status: 503 }
    );
  }

  try {
    const accessToken = await getUkgAccessToken(config);

    const directory = await resolveEmployeeDirectory(config, accessToken, codes);
    const byInternalId = new Map(Array.from(directory.values()).map((entry) => [entry.internalId, entry]));
    if (byInternalId.size === 0) {
      return Response.json({ laborCost: 0, breakdown: [] });
    }

    const payrollsPath = `/companies/${encodeURIComponent(config.companyId)}/payrolls`;
    let payrollsJson = cacheGet<{ payrolls?: RawPayroll[] }>(payrollsPath);
    if (payrollsJson === undefined) {
      payrollsJson = (await ukgGet(config, accessToken, payrollsPath)) as { payrolls?: RawPayroll[] };
      cacheSet(payrollsPath, payrollsJson, 60_000);
    }
    const payrolls = payrollsJson.payrolls ?? [];

    // Only payrolls actually paid inside the requested date range are relevant.
    const relevant = payrolls.filter((p) => !!p.pay_date && p.pay_date >= startDate && p.pay_date <= endDate);

    const matchesPerPayroll = await mapWithConcurrency(relevant, 6, async (payroll) => {
      const statementsPath = `/companies/${encodeURIComponent(config.companyId)}/payrolls/${payroll.id}/pay-statements`;
      // A FINALIZED payroll's statement list can never change — safe to cache indefinitely.
      // A still-open one is cached briefly, just to dedupe a burst of concurrent range requests.
      let json = cacheGet<{ pay_statements?: RawPayStatementSummary[] }>(statementsPath);
      if (json === undefined) {
        json = (await ukgGet(config, accessToken, statementsPath)) as { pay_statements?: RawPayStatementSummary[] };
        cacheSet(statementsPath, json, payroll.status === "FINALIZED" ? Infinity : 60_000);
      }
      return (json.pay_statements ?? [])
        .filter((s) => byInternalId.has(String(s.employee?.account_id)))
        .map((s) => ({ payroll, statementId: s.id, accountId: String(s.employee?.account_id) }));
    });

    const matches = matchesPerPayroll.flat();

    // UKG enforces a hard call-count quota on this integration (seen in practice: an
    // "x-calllimit-threshold" around 1500 calls per window), and there's no bulk gross-pay
    // endpoint — each uncached statement costs one real call. A wide date range across many
    // employees (e.g. a full year for every facility) can need thousands of them, which would
    // both blow the quota and still fail. Fail fast with a clear reason instead of burning the
    // quota partway through and coming back as an opaque 503.
    // Budget is per single request; callers that fan out across date buckets (budgetActuals.ts)
    // cap their own concurrency at 2 in-flight requests, so 2x this is the real worst case per
    // burst — kept comfortably under the ~1500 quota even when every bucket hits a cold payroll.
    const detailPathFor = (payrollId: string | number, statementId: string | number) =>
      `/companies/${encodeURIComponent(config.companyId)}/payrolls/${payrollId}/pay-statements/${statementId}`;
    const uncachedCount = matches.filter((m) => cacheGet(detailPathFor(m.payroll.id, m.statementId)) === undefined).length;
    const UNCACHED_CALL_BUDGET = 600;
    if (uncachedCount > UNCACHED_CALL_BUDGET) {
      return Response.json(
        {
          error: `This request needs ${uncachedCount} new UKG API calls to compute (one per employee per payroll in range), which is over this app's safety budget of ${UNCACHED_CALL_BUDGET} — set well under UKG's own call quota. Try a narrower date range or fewer employees; once a period's payrolls are finalized, re-requesting it is free (cached).`,
        },
        { status: 413 }
      );
    }

    const breakdown: LaborCostBreakdownEntry[] = await mapWithConcurrency(matches, 6, async ({ payroll, statementId, accountId }) => {
      const detailPath = detailPathFor(payroll.id, statementId);
      let detail = cacheGet<RawPayStatementDetail>(detailPath);
      if (detail === undefined) {
        detail = (await ukgGet(config, accessToken, detailPath)) as RawPayStatementDetail;
        cacheSet(detailPath, detail, payroll.status === "FINALIZED" ? Infinity : 60_000);
      }
      const grossPay = sumAmounts(detail.earnings);
      const employee = byInternalId.get(accountId);
      return {
        employeeCode: employee?.code ?? accountId,
        employeeName: employee?.name ?? accountId,
        payrollId: String(payroll.id),
        payrollName: payroll.name ?? `Payroll #${payroll.id}`,
        payDate: payroll.pay_date ?? "",
        periodStart: payroll.start_date ?? "",
        periodEnd: payroll.end_date ?? "",
        grossPay: Math.round(grossPay * 100) / 100,
      };
    });

    breakdown.sort((a, b) => a.employeeName.localeCompare(b.employeeName) || a.payDate.localeCompare(b.payDate));

    const laborCost = Math.round(breakdown.reduce((sum, b) => sum + b.grossPay, 0) * 100) / 100;

    return Response.json({ laborCost, statementCount: breakdown.length, breakdown });
  } catch (err) {
    if (err instanceof UkgApiError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
