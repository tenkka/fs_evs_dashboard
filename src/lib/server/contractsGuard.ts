import { z } from "zod";
import { getDocAsUser, getServerProfile, HttpError, requireUser } from "./firebaseAuth";
import { CONTRACT_MAX_BYTES } from "../contracts/constants";

const body = z.object({ contractId: z.string(), downloadUrl: z.string().max(4096) });

export async function contractRequest(request: Request, which: "original" | "viewer") {
  const parsed = body.safeParse(await request.json().catch(() => null));
  // Authenticate even malformed requests; the guard rejects an empty id before any contract read.
  const { contractId, downloadUrl } = parsed.data ?? { contractId: "", downloadUrl: "" };
  const record = await loadContractForServer(request, contractId, downloadUrl, which);
  return { ...record, downloadUrl };
}

export function checkContractURL(raw: string, bucket: string, id: string, expected: string) {
  const invalid = new HttpError(400, "Invalid contract location.");
  const prefix = `/v0/b/${bucket}/o/`;
  const parts = expected.split("/");
  if (parts.length !== 3 || parts[0] !== "contracts" || parts[1] !== id ||
      !parts[2] || parts[2] === "." || parts[2] === "..") throw invalid;
  try {
    const url = new URL(raw);
    if (url.origin !== "https://firebasestorage.googleapis.com" || url.username || url.password ||
        !url.pathname.startsWith(prefix) || decodeURIComponent(url.pathname.slice(prefix.length)) !== expected ||
        url.searchParams.get("alt") !== "media") throw invalid;
  } catch {
    throw invalid;
  }
}

export async function loadContractForServer(request: Request, contractId: string, downloadUrl: string, which: "original" | "viewer") {
  const user = await requireUser(request);
  if ((await getServerProfile(user)).role !== "admin") throw new HttpError(403, "Administrator access required.");
  const bucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  if (!bucket) throw new HttpError(503, "Storage is not configured.");
  if (!/^[A-Za-z0-9]{1,40}$/.test(contractId)) throw new HttpError(400, "Invalid contract id.");
  const record = await getDocAsUser(user, `contracts/${contractId}`);
  if (!record) throw new HttpError(404, "Contract not found.");
  const kind = record.fields?.kind?.stringValue;
  const expectedPath = record.fields?.[which === "original" ? "storagePath" : "viewerPath"]?.stringValue;
  if (!expectedPath && which === "viewer") throw new HttpError(409, "Not converted yet");
  if (!expectedPath || (kind !== "pdf" && kind !== "docx")) throw new HttpError(400, "Invalid contract file.");
  checkContractURL(downloadUrl, bucket, contractId, expectedPath);
  return { user, expectedPath, kind };
}

export async function fetchContractFile(url: string, signal: AbortSignal) {
  const res = await fetch(url, { signal, redirect: "error", cache: "no-store" });
  if (!res.ok || !res.body) throw new HttpError(503, "Could not fetch the contract. Retry shortly.");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > CONTRACT_MAX_BYTES) {
      await reader.cancel();
      throw new HttpError(413, "The contract exceeds 20 MB.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function contractError(status: number, error: string, retryable: boolean) {
  return Response.json({ error, retryable }, { status });
}

export function contractErrorResponse(error: unknown) {
  if (error instanceof HttpError) return contractError(error.status, error.message, error.status === 503);
  return contractError(500, "Something went wrong.", true);
}
