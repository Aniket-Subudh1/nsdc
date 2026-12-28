import { handleRoute } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { submitBatchAssessment } from "@/lib/server/services/batch-assessment";
import { requireAuth } from "@/lib/server/services/session";
import { trainingAssessmentSubmissionSchema } from "@/lib/server/validation";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{
    batchId: string;
  }>;
};

export async function POST(request: Request, context: RouteContext) {
  return handleRoute(
    request,
    async () => {
      const session = await requireAuth(request);
      const { batchId } = await context.params;
      const body = trainingAssessmentSubmissionSchema.parse(await request.json());

      return submitBatchAssessment(session, batchId, body, request.headers.get("x-request-id") ?? createPrefixedId("tasjob"));
    },
    {
      message: "Training and assessment data submitted to SIDH",
    },
  );
}
