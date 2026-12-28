import { packCertificateFailures } from "@/lib/certificate-zip";
import { ApiError, apiError, getRequestId } from "@/lib/server/http";
import { canManageBatchSync } from "@/lib/server/rbac";
import { downloadBatchCertificatesZip } from "@/lib/server/services/batches";
import { requireAuth } from "@/lib/server/services/session";
import { certificateZipRequestSchema } from "@/lib/server/validation";

export const runtime = "nodejs";
export const maxDuration = 300;

type RouteContext = {
  params: Promise<{
    batchId: string;
  }>;
};

export async function POST(request: Request, context: RouteContext) {
  const requestId = getRequestId(request.headers);

  try {
    const session = await requireAuth(request);
    if (!canManageBatchSync(session.user.roles)) {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission to manage batch certificates");
    }

    const { batchId } = await context.params;
    const result = await downloadBatchCertificatesZip(session, batchId, certificateZipRequestSchema.parse(await request.json()));

    return new Response(result.zip, {
      headers: {
        "content-disposition": `attachment; filename="${result.fileName.replaceAll('"', "")}"`,
        "content-type": "application/zip",
        "x-certificate-downloaded-count": String(result.downloadedCount),
        ...(result.failed.length > 0 ? { "x-certificate-failures": packCertificateFailures(result.failed) } : {}),
        "x-request-id": requestId,
      },
      status: 200,
    });
  } catch (error) {
    return apiError(error, requestId);
  }
}
