import { Timestamp } from "firebase/firestore";
import { HttpError, type AuthedUser } from "./firebaseAuth";

const PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "";
const root = () => `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

export type RestValue = {
  nullValue?: null;
  booleanValue?: boolean;
  integerValue?: string | number;
  doubleValue?: number | string;
  timestampValue?: string;
  stringValue?: string;
  bytesValue?: string;
  referenceValue?: string;
  geoPointValue?: { latitude?: number; longitude?: number };
  arrayValue?: { values?: RestValue[] };
  mapValue?: { fields?: Record<string, RestValue> };
};
type RestDocument = { name: string; fields?: Record<string, RestValue> };

function decodeTimestamp(value: string) {
  const match = /^(.*?)(?:\.(\d+))?Z$/.exec(value);
  if (!match) return Timestamp.fromDate(new Date(value));
  const seconds = Math.floor(Date.parse(`${match[1]}Z`) / 1000);
  const nanos = Number((match[2] ?? "").padEnd(9, "0").slice(0, 9));
  return new Timestamp(seconds, nanos);
}

export function decodeValue(value: RestValue): unknown {
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("timestampValue" in value && value.timestampValue) return decodeTimestamp(value.timestampValue);
  if ("arrayValue" in value) return (value.arrayValue?.values ?? []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue?.fields);
  if ("bytesValue" in value) return value.bytesValue;
  if ("referenceValue" in value) return value.referenceValue;
  if ("geoPointValue" in value) return value.geoPointValue;
  return null;
}

export function decodeFields(fields: Record<string, RestValue> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields ?? {}).map(([key, value]) => [key, decodeValue(value)]));
}

async function get(user: AuthedUser, url: string, signal?: AbortSignal) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${user.idToken}` }, cache: "no-store", signal });
  if (res.status === 404) return null;
  if (res.status === 403) throw new HttpError(403, "Access denied. Check that the contract notes rules are published.");
  if (!res.ok) throw new HttpError(503, "Could not read the contract data. Retry shortly.");
  return res.json();
}

/** READ-ONLY: one decoded document as the caller. */
export async function readDocAsUser(user: AuthedUser, path: string, signal?: AbortSignal) {
  const doc = await get(user, `${root()}/${path}`, signal) as RestDocument | null;
  return doc ? decodeFields(doc.fields) : null;
}

/** READ-ONLY: every document in a collection or subcollection as the caller. */
export async function listDocsAsUser(user: AuthedUser, path: string, signal?: AbortSignal, max = 500) {
  const out: { id: string; data: Record<string, unknown> }[] = [];
  let token = "";
  do {
    const page = await get(user, `${root()}/${path}?pageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, signal) as
      { documents?: RestDocument[]; nextPageToken?: string } | null;
    for (const doc of page?.documents ?? []) {
      out.push({ id: decodeURIComponent(doc.name.split("/").pop()!), data: decodeFields(doc.fields) });
    }
    token = page?.nextPageToken ?? "";
  } while (token && out.length < max);
  return out;
}
