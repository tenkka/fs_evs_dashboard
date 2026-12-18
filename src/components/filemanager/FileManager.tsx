"use client";

import { Fragment, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import {
  ChevronRight,
  Download,
  ExternalLink,
  Folder,
  FolderPlus,
  Loader2,
  MessageSquare,
  Pencil,
  Search,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { useAppDialog } from "@/components/AppDialog";
import { Header } from "@/components/layout/Header";
import { useAuthedUser } from "@/lib/UserContext";
import { kindLabelFor } from "@/lib/assistant/fileTypes";
import {
  ROOT_FOLDER,
  SYSTEM_FOLDERS,
  countFolderContents,
  createFolder,
  deleteFolderRecursive,
  deleteManagedFile,
  downloadFile,
  folderPath,
  formatBytes,
  isSystemFolder,
  openFile,
  renameFolder,
  uploadToFolder,
  useFolderFiles,
  useFolders,
  type ManagedFile,
  type ManagedFolder,
} from "@/lib/fileManager";
import { FileTypeIcon } from "./FileCard";

function formatDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function hrefFor(folderId: string): string {
  return folderId === ROOT_FOLDER ? "/file-manager" : `/file-manager/${encodeURIComponent(folderId)}`;
}

function errorText(code: string): string {
  return code === "permission-denied"
    ? "Firestore denied access. The File Manager rules may not be published yet (see docs/firebase-rules/README.md)."
    : `Error: ${code}`;
}

function messageOf(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

type UploadItem = { key: string; name: string; pct: number; error: string | null };
type DeleteDialog =
  | { kind: "folder"; folder: ManagedFolder; counts: { files: number; subfolders: number } | null; busy: boolean; error: string | null }
  | null;

let uploadCounter = 0;

const SPINNER = (
  <div className="flex items-center justify-center rounded-lg border border-border-hairline bg-surface-1 px-6 py-16">
    <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
  </div>
);

/** Shared, admin-only directory (T3). Rendered inside <RequireRole roles={["admin"]}>. */
export function FileManager({ folderId }: { folderId: string }) {
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const router = useRouter();
  const { folders, error: foldersError } = useFolders();
  const { files, error: filesError } = useFolderFiles(folderId);

  const isRoot = folderId === ROOT_FOLDER;
  const isSystem = isSystemFolder(folderId);
  // Never show "not found" while the folders are still loading.
  const folderKnown = isRoot || isSystem || (folders !== null && folders.some((f) => f.id === folderId));
  const folderMissing = !isRoot && !isSystem && folders !== null && !folderKnown;
  const waitingForFolders = !isRoot && !isSystem && folders === null && !foldersError;

  const [search, setSearch] = useState("");
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [savingFolder, setSavingFolder] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dialog, setDialog] = useState<DeleteDialog>(null);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [dragging, setDragging] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const crumbs = useMemo(() => (isRoot ? [] : folderPath(folderId, folders ?? [])), [isRoot, folderId, folders]);
  const q = search.trim().toLowerCase();
  const subfolders = useMemo(
    () => (folders ?? []).filter((f) => f.parentId === folderId && (!q || f.name.toLowerCase().includes(q))),
    [folders, folderId, q]
  );
  const systemRows = isRoot ? SYSTEM_FOLDERS.filter((f) => !q || f.name.toLowerCase().includes(q)) : [];
  const visibleFiles = useMemo(() => (files ?? []).filter((f) => !q || f.name.toLowerCase().includes(q)), [files, q]);

  const canAddHere = !isSystem && folderKnown;

  const handleCreateFolder = async () => {
    setSavingFolder(true);
    setActionError(null);
    try {
      await createFolder(newFolderName, folderId, persona);
      setNewFolderName("");
      setNewFolderOpen(false);
    } catch (e) {
      setActionError(messageOf(e, "Couldn't create the folder."));
    } finally {
      setSavingFolder(false);
    }
  };

  const handleRename = async (f: ManagedFolder) => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (!name || name === f.name) return;
    setActionError(null);
    try {
      await renameFolder(f.id, name);
    } catch (e) {
      setActionError(messageOf(e, "Couldn't rename the folder."));
    }
  };

  const handleUpload = async (list: FileList | File[] | null) => {
    if (!list || !canAddHere) return;
    const picked = Array.from(list);
    await Promise.all(
      picked.map(async (file) => {
        const key = `up-${++uploadCounter}`;
        setUploads((u) => [...u, { key, name: file.name, pct: 0, error: null }]);
        try {
          await uploadToFolder(folderId, file, persona, (pct) =>
            setUploads((u) => u.map((x) => (x.key === key ? { ...x, pct } : x)))
          );
          setUploads((u) => u.filter((x) => x.key !== key)); // the list clears as each upload finishes
        } catch (e) {
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: messageOf(e, "Upload failed.") } : x)));
        }
      })
    );
  };

  const openDeleteFolder = async (folder: ManagedFolder) => {
    setDialog({ kind: "folder", folder, counts: null, busy: false, error: null });
    try {
      const counts = await countFolderContents(folder.id);
      setDialog((d) => (d && d.folder.id === folder.id ? { ...d, counts } : d));
    } catch (e) {
      setDialog((d) => (d && d.folder.id === folder.id ? { ...d, error: messageOf(e, "Couldn't count the folder's contents.") } : d));
    }
  };

  const confirmDeleteFolder = async () => {
    if (!dialog) return;
    const folder = dialog.folder;
    setDialog({ ...dialog, busy: true, error: null });
    try {
      await deleteFolderRecursive(folder.id);
      setDialog(null);
    } catch (e) {
      setDialog((d) => (d ? { ...d, busy: false, error: messageOf(e, "Couldn't delete everything in the folder.") } : d));
    }
  };

  const setRowError = (id: string, msg: string | null) =>
    setRowErrors((r) => {
      const next = { ...r };
      if (msg) next[id] = msg;
      else delete next[id];
      return next;
    });

  const handleDeleteFile = async (f: ManagedFile) => {
    if (!await confirm({
      title: "Delete file",
      message: `Delete ${f.name}? This can't be undone.`,
      confirmLabel: "Delete",
      danger: true,
    })) return;
    setBusyFileId(f.id);
    setRowError(f.id, null);
    try {
      await deleteManagedFile(f);
    } catch (e) {
      setRowError(f.id, messageOf(e, "Couldn't delete the file."));
    } finally {
      setBusyFileId(null);
    }
  };

  const handleOpen = (f: ManagedFile) => {
    setRowError(f.id, null);
    // Called straight from the click so the new tab isn't popup-blocked.
    openFile(f).catch(() => setRowError(f.id, "Couldn't open this file."));
  };

  const handleDownload = async (f: ManagedFile) => {
    setRowError(f.id, null);
    try {
      await downloadFile(f);
    } catch (e) {
      setRowError(f.id, messageOf(e, "Couldn't download this file."));
    }
  };

  const loading = files === null && !filesError;

  return (
    <>
      <Header title="File Manager" description="Shared files for admins — folders, uploads, and files from the Assistant" />
      <main className="flex-1 space-y-4 p-5">
        {waitingForFolders ? (
          SPINNER
        ) : folderMissing ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-hairline bg-surface-1 px-6 py-16 text-center">
            <Folder className="h-6 w-6 text-text-muted" />
            <p className="text-sm font-medium text-text-primary">Folder not found</p>
            <Link href="/file-manager" className="text-sm text-series-1 hover:underline">
              Back to File Manager
            </Link>
          </div>
        ) : (
          <>
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <nav className="flex min-w-0 flex-wrap items-center gap-1 text-sm" aria-label="Breadcrumb">
                <Link href="/file-manager" className={clsx("hover:underline", isRoot ? "font-medium text-text-primary" : "text-text-secondary")}>
                  File Manager
                </Link>
                {crumbs.map((c, i) => (
                  <Fragment key={c.id}>
                    <ChevronRight className="h-3.5 w-3.5 text-text-muted" />
                    <Link
                      href={hrefFor(c.id)}
                      className={clsx("truncate hover:underline", i === crumbs.length - 1 ? "font-medium text-text-primary" : "text-text-secondary")}
                    >
                      {c.name}
                    </Link>
                  </Fragment>
                ))}
              </nav>

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 rounded-md border border-border-hairline bg-surface-1 px-2.5 py-1.5 text-sm text-text-secondary">
                  <Search className="h-3.5 w-3.5 text-text-muted" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search this folder"
                    aria-label="Search this folder"
                    className="w-40 bg-transparent text-text-primary outline-none"
                  />
                </label>
                {canAddHere && (
                  <>
                    <button
                      onClick={() => {
                        setNewFolderOpen(true);
                        setActionError(null);
                      }}
                      className="flex items-center gap-1.5 rounded-md border border-border-hairline bg-surface-1 px-3 py-1.5 text-sm font-medium text-text-primary hover:bg-surface-2"
                    >
                      <FolderPlus className="h-4 w-4" />
                      New folder
                    </button>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        void handleUpload(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    <button
                      onClick={() => uploadInputRef.current?.click()}
                      className="flex items-center gap-1.5 rounded-md bg-series-1 px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
                    >
                      <Upload className="h-4 w-4" />
                      Upload
                    </button>
                  </>
                )}
              </div>
            </div>

            {isSystem && <p className="text-xs text-text-muted">Filled automatically by the Assistant.</p>}

            {newFolderOpen && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  autoFocus
                  value={newFolderName}
                  maxLength={80}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreateFolder();
                    if (e.key === "Escape") setNewFolderOpen(false);
                  }}
                  placeholder="Folder name"
                  aria-label="Folder name"
                  className="rounded-md border border-border-hairline bg-surface-1 px-2.5 py-1.5 text-sm text-text-primary"
                />
                <button
                  onClick={() => void handleCreateFolder()}
                  disabled={!newFolderName.trim() || savingFolder}
                  className="rounded-md bg-series-1 px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {savingFolder ? "Creating…" : "Create"}
                </button>
                <button
                  onClick={() => {
                    setNewFolderOpen(false);
                    setNewFolderName("");
                  }}
                  className="rounded-md border border-border-hairline px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-2"
                >
                  Cancel
                </button>
              </div>
            )}

            {actionError && <p className="text-xs text-status-critical">{actionError}</p>}
            {foldersError && <p className="text-xs text-status-critical">Couldn&apos;t load folders. {errorText(foldersError)}</p>}

            {uploads.length > 0 && (
              <ul className="space-y-1 rounded-lg border border-border-hairline bg-surface-1 p-3 text-xs">
                {uploads.map((u) => (
                  <li key={u.key} className="flex items-center justify-between gap-3">
                    <span className="truncate text-text-primary">{u.name}</span>
                    {u.error ? (
                      <span className="flex shrink-0 items-center gap-2 text-status-critical">
                        {u.error}
                        <button
                          onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))}
                          className="text-text-muted hover:text-text-primary"
                        >
                          Dismiss
                        </button>
                      </span>
                    ) : (
                      <span className="shrink-0 text-text-muted">{u.pct}%</span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {/* Contents */}
            <div
              onDragOver={(e) => {
                if (!canAddHere || !e.dataTransfer.types.includes("Files")) return;
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                if (!canAddHere) return;
                e.preventDefault();
                setDragging(false);
                void handleUpload(e.dataTransfer.files);
              }}
              className={clsx("rounded-lg", dragging && "ring-2 ring-series-1/50")}
            >
              {filesError ? (
                <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-hairline bg-surface-1 px-6 py-16 text-center">
                  <TriangleAlert className="h-6 w-6 text-[#8a5a00]" />
                  <p className="text-sm font-medium text-text-primary">Couldn&apos;t load files</p>
                  <p className="max-w-sm text-sm text-status-critical">{errorText(filesError)}</p>
                </div>
              ) : loading || (folders === null && !foldersError) ? (
                SPINNER
              ) : systemRows.length + subfolders.length + visibleFiles.length === 0 ? (
                <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-hairline bg-surface-1 px-6 py-16 text-center">
                  <Folder className="h-6 w-6 text-text-muted" />
                  <p className="text-sm font-medium text-text-primary">{q ? "Nothing matches your search" : "This folder is empty"}</p>
                  {canAddHere && !q && <p className="max-w-sm text-sm text-text-muted">Create a folder or drop files here to upload them.</p>}
                </div>
              ) : (
                <ul className="divide-y divide-border-hairline rounded-lg border border-border-hairline bg-surface-1">
                  {systemRows.map((s) => (
                    <li key={s.id}>
                      <button
                        onClick={() => router.push(hrefFor(s.id))}
                        className="flex w-full items-center gap-3 p-3 text-left hover:bg-surface-2/60"
                      >
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-series-1/10 text-series-1">
                          <Folder className="h-4 w-4" />
                        </div>
                        <span className="text-sm font-medium text-text-primary">{s.name}</span>
                        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-text-muted">
                          Auto
                        </span>
                        <span className="ml-auto text-xs text-text-muted">Filled by the Assistant</span>
                      </button>
                    </li>
                  ))}

                  {subfolders.map((f) => (
                    <li key={f.id} className="group flex items-center gap-3 p-3 hover:bg-surface-2/60">
                      {renamingId === f.id ? (
                        <input
                          autoFocus
                          value={renameValue}
                          maxLength={80}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void handleRename(f);
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                          onBlur={() => setRenamingId(null)}
                          aria-label="Folder name"
                          className="flex-1 rounded-md border border-border-hairline bg-surface-2 px-2 py-1 text-sm text-text-primary"
                        />
                      ) : (
                        <button onClick={() => router.push(hrefFor(f.id))} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-series-1/10 text-series-1">
                            <Folder className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-text-primary">{f.name}</p>
                            <p className="truncate text-xs text-text-muted">
                              {f.createdByName || "—"} · {formatDate(f.createdAt)}
                            </p>
                          </div>
                        </button>
                      )}
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          onClick={() => {
                            setRenamingId(f.id);
                            setRenameValue(f.name);
                            setActionError(null);
                          }}
                          aria-label={`Rename ${f.name}`}
                          title="Rename"
                          className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-primary"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => void openDeleteFolder(f)}
                          aria-label={`Delete ${f.name}`}
                          title="Delete"
                          className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-status-critical"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  ))}

                  {visibleFiles.map((f) => {
                    const notReady = f.source === "chat_upload" && f.processing !== "ready";
                    const showOpenChat = (f.source === "chat_upload" || f.source === "ai_generated") && f.chatId && f.ownerUid === persona.id;
                    return (
                      <li key={f.id} className="p-3">
                        <div className="flex items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-series-1/10 text-series-1">
                            <FileTypeIcon name={f.name} className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-text-primary" title={f.name}>
                              {f.name}
                            </p>
                            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-text-muted">
                              <span>{kindLabelFor(f.name, f.contentType)}</span>
                              <span>· {formatBytes(f.sizeBytes)}</span>
                              <span>· {f.ownerName || "Unknown"}</span>
                              <span>· {formatDate(f.createdAt)}</span>
                              {notReady && (
                                <span className={f.processing === "failed" ? "text-status-critical" : ""}>
                                  · {f.processing === "failed" ? "Failed" : "Pending"}
                                </span>
                              )}
                              {showOpenChat && (
                                <Link href={`/assistant/${f.chatId}`} className="inline-flex items-center gap-1 text-series-1 hover:underline">
                                  · <MessageSquare className="h-3 w-3" />
                                  Open chat
                                </Link>
                              )}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              onClick={() => handleOpen(f)}
                              aria-label={`Open ${f.name}`}
                              title="Open"
                              className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-primary"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => void handleDownload(f)}
                              aria-label={`Download ${f.name}`}
                              title="Download"
                              className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-primary"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => void handleDeleteFile(f)}
                              disabled={busyFileId === f.id}
                              aria-label={`Delete ${f.name}`}
                              title="Delete"
                              className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-status-critical disabled:opacity-50"
                            >
                              {busyFileId === f.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                        </div>
                        {rowErrors[f.id] && <p className="mt-1 pl-12 text-xs text-status-critical">{rowErrors[f.id]}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </main>

      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Delete folder">
          <div className="absolute inset-0 bg-black/40" onClick={() => !dialog.busy && setDialog(null)} />
          <div className="relative w-full max-w-md space-y-4 rounded-lg border border-border-hairline bg-surface-1 p-5 shadow-xl">
            <h2 className="text-sm font-semibold text-text-primary">Delete folder</h2>
            {dialog.counts === null && !dialog.error ? (
              <p className="flex items-center gap-2 text-sm text-text-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                Counting…
              </p>
            ) : dialog.counts ? (
              <p className="text-sm text-text-secondary">
                Delete folder <strong className="text-text-primary">{dialog.folder.name}</strong> with {dialog.counts.files} files and{" "}
                {dialog.counts.subfolders} subfolders? This can&apos;t be undone.
              </p>
            ) : null}
            {dialog.error && <p className="text-xs text-status-critical">{dialog.error}</p>}
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDialog(null)}
                disabled={dialog.busy}
                className="rounded-md border border-border-hairline px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-2 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void confirmDeleteFolder()}
                disabled={dialog.busy || dialog.counts === null}
                className="flex items-center gap-1.5 rounded-md bg-status-critical px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {dialog.busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
