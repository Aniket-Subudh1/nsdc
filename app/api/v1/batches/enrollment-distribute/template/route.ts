import { apiError } from "@/lib/server/http";
import { buildMultiBatchEnrollmentTemplate } from "@/lib/server/services/batch-enrollment-jobs";
import { requireAuth } from "@/lib/server/services/session";
import { multiBatchEnrollmentBatchIdsSchema } from "@/lib/server/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();

  try {
    const session = await requireAuth(request);
    const url = new URL(request.url);
    const { batchIds } = multiBatchEnrollmentBatchIdsSchema.parse({
      batchIds: url.searchParams.getAll("batchIds").flatMap((value) => value.split(",")).filter(Boolean),
    });
    const { buffer, fileName, total } = await buildMultiBatchEnrollmentTemplate(session, batchIds);

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "x-eligible-learner-count": String(total),
        "x-request-id": requestId,
      },
    });
  } catch (error) {
    return apiError(error, requestId);
  }
}
