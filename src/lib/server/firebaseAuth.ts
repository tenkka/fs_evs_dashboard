import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Role } from "@/lib/auth";

// Server-side identity without a service account: verify the caller's Firebase ID token against
// Google's public keys, then read their profile through Firestore REST *as them* (rules apply).
// Nothing here can write to Firestore.

const PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "";
const JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}
export type AuthedUser = { uid: string; idToken: string };

/** Verifies the Firebase ID token in "Authorization: Bearer <token>". Throws HttpError(401). */
export async function requireUser(request: Request): Promise<AuthedUser> {
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "");
  if (!match || !PROJECT_ID) throw new HttpError(401, "Sign in to use the assistant.");
  try {
    const { payload } = await jwtVerify(match[1], JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID,
      algorithms: ["RS256"],
    });
    if (typeof payload.sub !== "string" || !payload.sub) throw new Error("missing sub");
    return { uid: payload.sub, idToken: match[1] };
  } catch {
    throw new HttpError(401, "Your session expired — sign in again.");
  }
}

/** READ-ONLY: reads users/{uid} through Firestore REST AS THE USER (rules apply). Mirrors personaFromUserDoc(). */
export async function getServerProfile(user: AuthedUser): Promise<{ role: Role; facility: string }> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${encodeURIComponent(user.uid)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${user.idToken}` }, cache: "no-store" });
  if (!res.ok) return { role: "employee", facility: "" }; // least privilege
  const json = (await res.json()) as { fields?: Record<string, { stringValue?: string }> };
  const raw = (json.fields?.role?.stringValue ?? "").trim().toLowerCase();
  const role: Role = raw === "admin" || raw === "manager" ? raw : "employee";
  const facility = role === "admin" ? "all" : (json.fields?.facility?.stringValue ?? "").trim() || "riverside";
  return { role, facility };
}

/** READ-ONLY: GET any doc path as the user (rules apply). Returns null on 403/404. Used by the attachments DELETE route. */
export async function getDocAsUser(
  user: AuthedUser,
  path: string
): Promise<{ fields?: Record<string, { stringValue?: string }> } | null> {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${path}`, {
    headers: { Authorization: `Bearer ${user.idToken}` },
    cache: "no-store",
  });
  return res.ok ? res.json() : null;
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  return Response.json({ error: "Something went wrong." }, { status: 500 });
}
