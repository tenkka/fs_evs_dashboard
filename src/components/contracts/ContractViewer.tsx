"use client";

import { useEffect, useState } from "react";
import { getViewerSource } from "@/lib/contracts/contracts";
import type { ContractView } from "@/lib/contracts/list";

type Source = Awaited<ReturnType<typeof getViewerSource>>;
export function useViewer(contract: Pick<ContractView, "id" | "viewerPath">, initialPage = 1, blobOnly = false) {
  const [source, setSource] = useState<Source | null>();
  const { id, viewerPath } = contract;
  const stamp = `${id}:${initialPage}`;
  const [pageState, setPageState] = useState({ stamp, page: initialPage });
  if (pageState.stamp !== stamp) setPageState({ stamp, page: initialPage });
  const page = pageState.stamp === stamp ? pageState.page : initialPage;
  const setPage = (next: number) => setPageState({ stamp, page: next });
  useEffect(() => {
    if (!viewerPath) return;
    let active = true;
    let objectUrl: string | undefined;
    getViewerSource({ id, viewerPath }, blobOnly).then((value) => {
      if (value.mode === "blob") {
        if (!active) URL.revokeObjectURL(value.url);
        else objectUrl = value.url;
      }
      if (active) setSource(value);
    }).catch(() => { if (active) setSource(null); });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, viewerPath, blobOnly]);
  return { source, page, jump: (number: number) => {
    if (source?.mode === "url") window.open(`${source.url}#page=${number}`, "_blank", "noopener,noreferrer");
    else setPage(number);
  } };
}

export function ContractViewer({ viewer, scanned }: { viewer: ReturnType<typeof useViewer>; scanned?: boolean }) {
  const { source, page } = viewer;
  return (
    <section className="flex h-[55vh] min-w-0 flex-col overflow-hidden rounded-lg border border-border-hairline bg-surface-1 lg:h-[76vh]">
      {scanned && <p className="px-3 py-2 text-xs text-text-secondary">Scanned document — use the page links.</p>}
      {source?.mode === "blob" ? (
        <iframe key={page} title="Contract PDF" className="w-full flex-1" src={`${source.url}#page=${page}`} />
      ) : (
        <p className="m-auto p-4 text-center text-text-secondary">
          {source === undefined ? "Loading preview…" : !source ? "Could not open this document." : (
            <>Preview unavailable on this address — <a className="text-series-1 underline" href={`${source.url}#page=${page}`}
              target="_blank" rel="noopener noreferrer">Open in new tab</a></>
          )}
        </p>
      )}
    </section>
  );
}
