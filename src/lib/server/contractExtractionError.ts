import Anthropic, { type APIError } from "@anthropic-ai/sdk";
import { z } from "zod";

// Provider messages may echo input. Read them for classification only: the
// returned message is displayed to admins AND saved as processingError.
const providerBody = z.object({
  error: z.object({ message: z.string().optional(), type: z.string().optional() }).optional(),
  request_id: z.string().optional(),
});
const knownTypes = new Set([
  "invalid_request_error", "authentication_error", "permission_error", "not_found_error",
  "rate_limit_error", "timeout_error", "overloaded_error", "api_error", "billing_error",
  "request_too_large", "request_too_large_error",
]);

export function contractExtractionError(error: APIError) {
  const body = providerBody.safeParse(error.error).data;
  const type = error.type ?? body?.error?.type;
  const id = error.requestID ?? body?.request_id;
  const detail = body?.error?.message ?? error.message;
  const diagnostics = [
    error.status ? `HTTP ${error.status}` : null,
    type && knownTypes.has(type) ? type : null,
    id && /^req_[a-zA-Z0-9_-]{1,80}$/.test(id) ? id : null,
  ].filter(Boolean).join(" · ");
  function report(status: number, message: string, retryable: boolean) {
    return { status, retryable, message: diagnostics ? `${message} (Anthropic: ${diagnostics})` : message };
  }

  if (error instanceof Anthropic.APIConnectionTimeoutError || error.status === 408 || error.status === 504 || type === "timeout_error") {
    return report(504, "The AI request timed out. Retry shortly.", true);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return report(502, "Could not connect to the AI service. Retry shortly.", true);
  }
  if (error.status === 429 || type === "rate_limit_error") {
    return report(429, "The AI rate limit was reached. Retry shortly.", true);
  }
  if (type === "billing_error" || error.status === 402 || /credit balance|insufficient credits|billing limit/i.test(detail)) {
    return report(502, "AI billing or credit limit reached. Check the Anthropic account before retrying.", false);
  }
  if (error.status === 401 || error.status === 403 || type === "authentication_error" || type === "permission_error") {
    return report(502, "AI authentication or access failed. Check the server’s API key and model permissions.", true);
  }
  if (error.status === 404 || type === "not_found_error") {
    return report(502, "The AI model or endpoint was not found. Check the extraction configuration.", false);
  }
  if (error.status === 413 || type === "request_too_large" || type === "request_too_large_error" ||
      /(?:request|payload|request body) (?:is )?too large/i.test(detail)) {
    return report(413, "The complete AI request exceeds the provider’s size limit.", false);
  }
  if (error.status === 400 || error.status === 422 || type === "invalid_request_error") {
    if (/prompt is too long|context (?:window|length|limit)|too many (?:input )?tokens|input token limit/i.test(detail)) {
      const counts = detail.match(/prompt is too long:\s*(\d{1,9}) tokens > (\d{1,9}) maximum/i);
      const limit = counts ? ` (${counts[1]} tokens, maximum ${counts[2]})` : "";
      return report(422, `The request exceeds the AI model’s context limit${limit}.`, false);
    }
    if (/too many pages|page (?:count )?limit|(?:maximum|more than|at most|exceeds?|up to)(?: of)? \d+ pages|\d+ pages.{0,40}exceeds the maximum/i.test(detail)) {
      return report(422, "The AI service rejected the PDF because it exceeds the page limit.", false);
    }
    if (/pdf (?:page |file )?(?:is )?too large|page dimensions.{0,30}(?:exceed|too large)/i.test(detail)) {
      return report(422, "The AI service reported that the PDF or one of its pages exceeds its size limit.", false);
    }
    if (/password[- ]protected|encrypted (?:pdf|document)|(?:pdf|document) is encrypted/i.test(detail)) {
      return report(422, "The AI service reported an encrypted or password-protected PDF.", false);
    }
    if (/invalid base64|not valid base64|base64 (?:decoding|encoding) failed/i.test(detail)) {
      return report(502, "The AI service rejected the document encoding in the request.", false);
    }
    if (/output_config|output_format|json schema|structured output|schema (?:is )?too complex/i.test(detail)) {
      return report(502, "The AI service rejected the extraction output settings or JSON schema.", false);
    }
    if (/max_tokens|anthropic-beta|beta flag|fallbacks?|\bmodel\b.*(?:not (?:found|supported|available)|does not support)|invalid model/i.test(detail)) {
      return report(502, "The AI service rejected the model or request settings. Check the extraction configuration.", false);
    }
    const invalidPdf = /(?:invalid|not a valid|corrupt|malformed|unreadable) pdf|pdf(?: file| document| specified)? (?:is |was )?(?:invalid|not valid|corrupt|malformed|unreadable)/i;
    const failedRead = /(?:(?:unable to|failed to|could not|cannot) (?:read|parse|process|open)|error (?:reading|parsing|processing)) (?:the |this |provided )?(?:pdf|document)/i;
    if (invalidPdf.test(detail) || failedRead.test(detail)) {
      return report(422, "The AI service could not read this PDF. Check the original or try a new PDF export.", false);
    }
    return report(502, "The AI service rejected the extraction request. The specific cause could not be identified.", false);
  }
  return report(502, "The AI service is unavailable. Retry shortly.", true);
}
