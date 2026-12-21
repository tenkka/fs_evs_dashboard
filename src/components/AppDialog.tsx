"use client";

import {
  createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode,
} from "react";

type ConfirmRequest = {
  kind: "confirm";
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
};

type PromptRequest = {
  kind: "prompt";
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  placeholder: string;
  match?: string;
  resolve: (value: string | null) => void;
};

type Request = ConfirmRequest | PromptRequest;

export type ConfirmOptions = {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

export type PromptOptions = {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  placeholder?: string;
  /** When set, Confirm stays disabled until the input equals this value (e.g. DELETE). */
  match?: string;
};

type AppDialogApi = {
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
  prompt: (options: PromptOptions | string) => Promise<string | null>;
};

const AppDialogContext = createContext<AppDialogApi | null>(null);

export function useAppDialog(): AppDialogApi {
  const api = useContext(AppDialogContext);
  if (!api) throw new Error("useAppDialog must be used within AppDialogProvider.");
  return api;
}

function normalizeConfirm(options: ConfirmOptions | string): Omit<ConfirmRequest, "kind" | "resolve"> {
  const o = typeof options === "string" ? { message: options } : options;
  return {
    title: o.title ?? "Confirm",
    message: o.message,
    confirmLabel: o.confirmLabel ?? "Confirm",
    cancelLabel: o.cancelLabel ?? "Cancel",
    danger: !!o.danger,
  };
}

function normalizePrompt(options: PromptOptions | string): Omit<PromptRequest, "kind" | "resolve"> {
  const o = typeof options === "string" ? { message: options } : options;
  return {
    title: o.title ?? "Confirm",
    message: o.message,
    confirmLabel: o.confirmLabel ?? "Continue",
    cancelLabel: o.cancelLabel ?? "Cancel",
    placeholder: o.placeholder ?? "",
    match: o.match,
  };
}

export function AppDialogProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null);
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const messageId = useId();

  const confirm = useCallback((options: ConfirmOptions | string) => new Promise<boolean>((resolve) => {
    setRequest({ kind: "confirm", ...normalizeConfirm(options), resolve });
  }), []);

  const prompt = useCallback((options: PromptOptions | string) => new Promise<string | null>((resolve) => {
    setInput("");
    setRequest({ kind: "prompt", ...normalizePrompt(options), resolve });
  }), []);

  const finish = useCallback((ok: boolean) => {
    setRequest((current) => {
      if (!current) return null;
      if (current.kind === "confirm") current.resolve(ok);
      else current.resolve(ok ? input : null);
      return null;
    });
    setInput("");
  }, [input]);

  useEffect(() => {
    if (!request) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, finish]);

  useEffect(() => {
    if (request?.kind === "prompt") inputRef.current?.focus();
  }, [request]);

  const matchOk = request?.kind !== "prompt" || !request.match || input === request.match;

  return (
    <AppDialogContext.Provider value={{ confirm, prompt }}>
      {children}
      {request && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" role="presentation">
          <div className="absolute inset-0 bg-black/40" onClick={() => finish(false)} aria-hidden />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={messageId}
            className="relative w-full max-w-md space-y-4 rounded-lg border border-border-hairline bg-surface-1 p-5 text-text-primary shadow-xl"
          >
            <h2 id={titleId} className="text-sm font-semibold">{request.title}</h2>
            <p id={messageId} className="whitespace-pre-line text-sm text-text-secondary">{request.message}</p>
            {request.kind === "prompt" && (
              <input
                ref={inputRef}
                className="w-full rounded-md border border-border-hairline bg-surface-1 px-2.5 py-2 text-sm text-text-primary focus:border-series-1"
                value={input}
                placeholder={request.placeholder}
                aria-label={request.match ? `Type ${request.match} to confirm` : "Confirmation text"}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && matchOk) {
                    e.preventDefault();
                    finish(true);
                  }
                }}
              />
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="rounded-md border border-border-hairline px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-2"
                onClick={() => finish(false)}
              >
                {request.cancelLabel}
              </button>
              <button
                type="button"
                disabled={!matchOk}
                className={`rounded-md px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 ${
                  request.kind === "prompt" || (request.kind === "confirm" && request.danger)
                    ? "bg-status-critical"
                    : "bg-series-1"
                }`}
                onClick={() => finish(true)}
              >
                {request.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppDialogContext.Provider>
  );
}
