import { z } from "zod";
import { emailAddress, MAIL_MAX_RECIPIENTS } from "@/lib/contracts/notes";
import { contractError, contractErrorResponse } from "@/lib/server/contractsGuard";
import { getDocAsUser, getServerProfile, HttpError, requireUser } from "@/lib/server/firebaseAuth";
import { allowedDomains, blockedRecipients, mailProvider } from "@/lib/server/mail";

export const runtime = "nodejs";
export const maxDuration = 60;

const body = z.object({
  contractId: z.string().regex(/^[A-Za-z0-9]{1,40}$/),
  to: z.array(emailAddress).min(1).max(MAIL_MAX_RECIPIENTS),
  subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/),
  text: z.string().trim().min(1).max(100_000),
  attachment: z.object({ name: z.string().regex(/^[A-Za-z0-9 ._-]{1,90}\.pdf$/), base64: z.string().max(4_000_000) }).optional(),
});

async function requireAdmin(request: Request) {
  const user = await requireUser(request);
  if ((await getServerProfile(user)).role !== "admin") throw new HttpError(403, "Administrator access required.");
  return user;
}

export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    return Response.json({ available: !!mailProvider(), allowedDomains: allowedDomains() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return contractErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireAdmin(request);
    const provider = mailProvider();
    if (!provider) return contractError(503, "Email sending is not connected yet.", false);
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return contractError(400, "Check the recipients, subject and message.", false);
    const { contractId, to, subject, text, attachment } = parsed.data;
    const blocked = blockedRecipients(to);
    if (blocked.length) return contractError(400, `These addresses are not allowed: ${blocked.join(", ")}`, false);
    if (!await getDocAsUser(user, `contracts/${contractId}`)) throw new HttpError(404, "Contract not found.");
    let file;
    if (attachment) {
      const bytes = Buffer.from(attachment.base64, "base64");
      if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) return contractError(400, "Invalid attachment.", false);
      file = { name: attachment.name, bytes };
    }
    await provider.send({ to, subject, text, attachment: file });
    return Response.json({ sent: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return contractErrorResponse(error);
  }
}
