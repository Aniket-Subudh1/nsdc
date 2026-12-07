import { handleRoute } from "@/lib/server/http";
import { createLearnerProgram, listLearnerPrograms } from "@/lib/server/services/learner-programs";
import { requireAuth } from "@/lib/server/services/session";
import { createLearnerProgramSchema } from "@/lib/server/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleRoute(request, async () => listLearnerPrograms(await requireAuth(request)), {
    message: "Learner programs loaded",
  });
}

export async function POST(request: Request) {
  return handleRoute(
    request,
    async () => {
      const session = await requireAuth(request);
      const { name } = createLearnerProgramSchema.parse(await request.json());

      return createLearnerProgram(session, name, request.headers.get("x-request-id") ?? undefined);
    },
    {
      message: "Learner program added",
      status: 201,
    },
  );
}
