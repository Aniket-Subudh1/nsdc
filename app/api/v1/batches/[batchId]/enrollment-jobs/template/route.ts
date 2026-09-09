import { apiError } from "@/lib/server/http";
import { buildBatchEnrollmentTemplate } from "@/lib/server/services/batch-enrollment-jobs";
import { requireAuth } from "@/lib/server/services/session";
import { completedCourseListModeSchema } from "@/lib/server/validation";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{
    batchId: string;
  }>;
};

export async function GET(request: Request, context: RouteContext) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();

  try {
    const session = await requireAuth(request);
    const { batchId } = await context.params;
    const url = new URL(request.url);
    const completedCourse = completedCourseListModeSchema.parse(url.searchParams.get("completedCourse") || undefined);
    const { buffer, fileName, total } = await buildBatchEnrollmentTemplate(session, batchId, { completedCourse });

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
