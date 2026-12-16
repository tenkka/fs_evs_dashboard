import assert from "node:assert/strict";
import test from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { contractExtractionError } from "./contractExtractionError";

function rejection(message: string, status = 400, type = "invalid_request_error") {
  return contractExtractionError(Anthropic.APIError.generate(status, {
    type: "error", error: { type, message }, request_id: "req_body123",
  }, undefined, new Headers({ "request-id": "req_header123" })));
}

test("PDF-specific errors identify the reported problem, not a guessed cause", () => {
  for (const [detail, reason] of [
    ["The PDF specified was not valid.", "could not read"],
    ["Could not process PDF", "could not read"],
    ["This PDF is password-protected", "password-protected"],
    ["A maximum of 100 pages is allowed", "page limit"],
    ["PDF page dimensions exceed the allowed size", "size limit"],
  ]) {
    const result = rejection(detail);
    assert.equal(result.status, 422);
    assert.equal(result.retryable, false);
    assert.ok(result.message.includes(reason), result.message);
  }
});

test("token limits show provider counts and trace info without blaming the PDF", () => {
  const result = rejection("prompt is too long: 230000 tokens > 200000 maximum");
  assert.match(result.message, /context limit \(230000 tokens, maximum 200000\)/);
  assert.match(result.message, /HTTP 400 · invalid_request_error · req_header123/);
  assert.doesNotMatch(result.message, /PDF|req_body/);
  assert.equal(result.retryable, false);
});

test("request errors are distinct from PDF failures", () => {
  for (const [detail, reason] of [
    ["output_config.format.schema: invalid JSON schema", "output settings"],
    ["model does not support documents", "model or request settings"],
    ["max_tokens must be positive", "model or request settings"],
    ["Your credit balance is too low", "billing"],
    ["messages.0.content.0.source.data: invalid base64", "encoding"],
    ["document: invalid parameter", "specific cause could not be identified"],
  ]) {
    const result = rejection(detail);
    assert.equal(result.status, 502);
    assert.ok(result.message.includes(reason), result.message);
    assert.doesNotMatch(result.message, /PDF/);
  }
  assert.match(rejection("Too large", 413, "request_too_large").message, /complete AI request/);
});

test("unknown errors never echo provider content or untrusted diagnostic fields", () => {
  const result = contractExtractionError(Anthropic.APIError.generate(400, {
    error: { type: "private-type", message: "private contract https://example.test/?token=secret sk-ant-example" },
    request_id: "req_bad secret",
  }, undefined, new Headers()));
  assert.match(result.message, /rejected the extraction request.*HTTP 400/);
  assert.doesNotMatch(result.message, /PDF|private|https|secret|sk-ant|req_bad/);
  assert.equal(result.retryable, false);
});

test("stream errors without HTTP status use the body request ID and fit the queue limit", () => {
  const id = `req_${"a".repeat(80)}`;
  const result = contractExtractionError(new Anthropic.APIError(undefined, {
    error: { type: "invalid_request_error", message: "prompt is too long: 999999999 tokens > 100000000 maximum" },
    request_id: id,
  }, undefined, new Headers()));
  assert.ok(result.message.includes(id));
  assert.match(result.message, /context limit/);
  assert.ok(result.message.length <= 300);
});

test("provider authentication never signs the user out and temporary failures remain retryable", () => {
  assert.equal(rejection("Unauthorized", 401, "authentication_error").status, 502);
  assert.equal(rejection("Slow down", 429, "rate_limit_error").status, 429);
  assert.equal(rejection("Busy", 529, "overloaded_error").retryable, true);
  assert.equal(contractExtractionError(new Anthropic.APIConnectionTimeoutError()).status, 504);
});
