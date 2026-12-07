import { handleRoute } from "@/lib/server/http";
import { deleteLearnerProgram } from "@/lib/server/services/learner-programs";
import { requireAuth } from "@/lib/server/services/session";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{
    learnerProgramId: string;
  }>;
};

export async function DELETE(request: Request, context: RouteContext) {
  return handleRoute(
    request,
    async () => {
      const session = await requireAuth(request);
      const { learnerProgramId } = await context.params;

      return deleteLearnerProgram(session, learnerProgramId, request.headers.get("x-request-id") ?? undefined);
    },
    {
      message: "Learner program deleted",
    },
  );
}
