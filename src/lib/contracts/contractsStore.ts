"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { collection, onSnapshot, orderBy, query } from "firebase/firestore";
import { auth, db } from "../firebase";
import { useAuthedUser } from "../UserContext";
import { CONTRACT_COLLECTIONS } from "./firebaseSafety";
import { contractDocument, historyDocument } from "./documents";
import { todayLocal } from "./dates";
import { contractView, needsAttention } from "./list";
import { agreement, resolveVersions, timeline } from "./versions";
import { activateDue } from "./versionWrites";
import type { ContractDoc, ContractHistoryEvent } from "./types";

type Store = { uid: string | null; docs: (ContractDoc & { id: string })[] | null; error: string | null };
const empty: Store = { uid: null, docs: null, error: null };
let state = empty;
const subscribers = new Set<() => void>();
const activating = new Set<string>();
let stop: (() => void) | undefined;

function publish(next: Store) {
  state = next;
  subscribers.forEach((notify) => notify());
}

// AppShell mounts the sidebar outside the contracts layout. Both surfaces
// subscribe here; no provider or second collection listener is needed.
export function subscribeContracts(uid: string, notify: () => void) {
  if (!auth || !db || auth.currentUser?.uid !== uid) return () => {};
  if (state.uid !== uid) {
    stop?.();
    publish({ ...empty, uid });
    const unsubscribe = onSnapshot(collection(db, CONTRACT_COLLECTIONS.contracts), { includeMetadataChanges: true },
      (snapshot) => {
        if (state.uid !== uid || auth?.currentUser?.uid !== uid) return;
        // Don't display a previous account's cached data before the server authorizes this listener.
        if (snapshot.metadata.fromCache && !state.docs) return;
        const docs = [];
        for (const item of snapshot.docs) {
          const parsed = contractDocument.safeParse(item.data({ serverTimestamps: "estimate" }));
          if (!parsed.success) {
            publish({ uid, docs: null, error: "A contract has invalid data. Contact an administrator." });
            return;
          }
          if (!parsed.data.uploadPending) docs.push({ id: item.id, ...parsed.data });
        }
        publish({ uid, docs, error: null });
      },
      (error) => {
        if (state.uid !== uid) return;
        publish({ uid, docs: null, error: error.code === "permission-denied"
          ? "Access denied. Check that the contract rules are published."
          : "Could not load contracts. Check your connection." });
      });
    const unwatch = onAuthStateChanged(auth, (user) => {
      if (state.uid === uid && user?.uid !== uid) {
        unsubscribe();
        publish(empty);
      }
    });
    stop = () => { unsubscribe(); unwatch(); };
  }
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      stop?.();
      stop = undefined;
      state = empty;
    }
  };
}

export function contractSnapshot(uid: string): Store {
  return state.uid === uid && auth?.currentUser?.uid === uid ? state : empty;
}

export function useToday() {
  const [today, setToday] = useState(todayLocal);
  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      setToday(todayLocal());
      const midnight = new Date();
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(refresh, Math.max(1, midnight.getTime() - Date.now()));
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return today;
}

export function useContracts(enabled = true) {
  const { persona } = useAuthedUser();
  const uid = enabled && persona.role === "admin" ? persona.id : null;
  const subscribe = useCallback((notify: () => void) => uid ? subscribeContracts(uid, notify) : () => {}, [uid]);
  const { docs, error } = useSyncExternalStore(subscribe, () => uid ? contractSnapshot(uid) : empty, () => empty);
  const today = useToday();
  const contracts = useMemo(() => docs && resolveVersions(docs, today).map((doc) => contractView(doc, today)), [docs, today]);
  useEffect(() => {
    if (!uid || !docs) return;
    for (const record of docs) {
      if (record.status !== "scheduled" || !record.effectiveDate || record.effectiveDate > today) continue;
      const key = `${uid}:${agreement(record)}`;
      if (activating.has(key)) continue;
      activating.add(key);
      // The derived view above stays correct offline. Reconcile persisted
      // statuses on the next server snapshot if connectivity was interrupted.
      void activateDue(timeline(docs, record), persona, today)
        .catch(() => {}).finally(() => activating.delete(key));
    }
  }, [docs, uid, persona, today]);
  return { contracts, error };
}

export function useContractAttentionCount(enabled: boolean) {
  const { contracts } = useContracts(enabled);
  return contracts?.filter(needsAttention).length ?? 0;
}

export function useContract(id: string) {
  const { contracts, error } = useContracts();
  return { contract: contracts?.find((c) => c.id === id), loading: contracts === null && !error, error };
}

export function useContractHistory(id: string) {
  const { persona } = useAuthedUser();
  const uid = persona.id;
  const [result, setResult] = useState<{
    id: string; uid: string; events: ContractHistoryEvent[]; error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!db || persona.role !== "admin" || !id) return;
    const history = collection(db, CONTRACT_COLLECTIONS.contracts, id, CONTRACT_COLLECTIONS.history);
    const fail = () => setResult({ uid, id, events: [], error: "Unable to load history." });
    return onSnapshot(query(history, orderBy("at", "desc")), { includeMetadataChanges: true }, (snap) => {
      if (snap.metadata.fromCache || auth?.currentUser?.uid !== uid) return;
      const events = [];
      for (const doc of snap.docs) {
        const event = historyDocument.safeParse(doc.data({ serverTimestamps: "estimate" }));
        if (!event.success) return fail();
        events.push(event.data);
      }
      setResult({ uid, id, events, error: null });
    }, fail);
  }, [uid, persona.role, id]);
  return result?.uid === uid && result.id === id && persona.role === "admin" ? result : null;
}
