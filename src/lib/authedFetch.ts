"use client";

import { auth } from "./firebase";

/** fetch() with the signed-in user's Firebase ID token, so the server routes can verify who is calling. */
export async function authedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = await auth?.currentUser?.getIdToken();
  if (!token) throw new Error("You're signed out — sign in again.");
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}
