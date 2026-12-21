import sanitizeHtml from "sanitize-html";
import { launchBrowser } from "./reports";
import { HttpError } from "./firebaseAuth";
import { MIN_CONVERTED_TEXT_CHARS } from "../contracts/constants";

export function buildContractPreviewHtml(bodyHtml: string) {
  const fragment = sanitizeHtml(bodyHtml, {
    allowedTags: "h1 h2 h3 h4 h5 h6 p strong b em i u sup sub ul ol li table thead tbody tr th td br hr blockquote span div".split(" "),
    allowedAttributes: { td: ["colspan", "rowspan"], th: ["colspan", "rowspan"] },
  });
  const text = fragment.replace(/<[^>]+>/g, " ").replace(/&nbsp;|\s+/g, " ").trim();
  if (text.length < MIN_CONVERTED_TEXT_CHARS) {
    throw new HttpError(422, "This Word file has almost no text (it may be scanned images). Upload a PDF of the contract instead.");
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font:11pt/1.35 "Times New Roman",serif;margin:0;overflow-wrap:anywhere}
    table{border-collapse:collapse;width:100%}td,th{border:1px solid #555;padding:4pt}
    h1,h2,h3,h4,h5,h6{break-after:avoid}tr{break-inside:avoid}
    </style></head><body>${fragment}</body></html>`;
}

export async function renderContractPreview(html: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const browser = await launchBrowser();
  const abort = () => { void browser.close().catch(() => {}); };
  signal.addEventListener("abort", abort);
  try {
    signal.throwIfAborted();
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (req) => req.abort());
    await page.setContent(html, { waitUntil: "load" });
    return await page.pdf({
      format: "Letter", displayHeaderFooter: true, headerTemplate: "<div></div>",
      margin: { top: "0.8in", right: "0.8in", bottom: "0.8in", left: "0.8in" },
      footerTemplate: '<div style="font-size:9pt;width:100%;text-align:center">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
    });
  } finally {
    signal.removeEventListener("abort", abort);
    await browser.close();
  }
}
