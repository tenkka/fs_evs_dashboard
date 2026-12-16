import mammoth from "mammoth";
import { CONVERTED_PDF_MAX_BYTES } from "@/lib/contracts/constants";
import { buildContractPreviewHtml, renderContractPreview } from "@/lib/server/contractPreview";
import { contractError, contractErrorResponse, contractRequest, fetchContractFile } from "@/lib/server/contractsGuard";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    const { kind, downloadUrl } = await contractRequest(request, "original");
    if (kind !== "docx") return contractError(400, "Expected a Word document.", false);
    const buffer = await fetchContractFile(downloadUrl, request.signal);
    const invalid = () => contractError(422, "Couldn't read this Word file. Upload a PDF instead.", false);
    if (!buffer.subarray(0, 4).equals(Buffer.from("PK\x03\x04"))) return invalid();
    const result = await mammoth.convertToHtml({ buffer }, {
      convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
      externalFileAccess: false,
    }).catch(() => null);
    if (!result) return invalid();
    const pdf = await renderContractPreview(buildContractPreviewHtml(result.value), request.signal);
    if (pdf.length > CONVERTED_PDF_MAX_BYTES) return contractError(413, "Upload a PDF export of this contract instead.", false);
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Cache-Control": "no-store" } });
  } catch (error) {
    return request.signal.aborted ? new Response(null, { status: 499 }) : contractErrorResponse(error);
  }
}
