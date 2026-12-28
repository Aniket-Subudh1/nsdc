import { handleRoute } from "@/lib/server/http";
import { getBatchAssessmentPage } from "@/lib/server/services/batch-assessment";
import { requireAuth } from "@/lib/server/services/session";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{
    batchId: string;
  }>;
};

export async function GET(request: Request, context: RouteContext) {
  return handleRoute(
    request,
    async () => {
      const session = await requireAuth(request);
      const { batchId } = await context.params;

      return getBatchAssessmentPage(session, batchId);
    },
    {
      message: "Batch attendance summary loaded",
    },
  );
}