import { handleRoute } from "@/lib/server/http";
import { commitMultiBatchEnrollmentJobs } from "@/lib/server/services/batch-enrollment-jobs";
import { requireAuth } from "@/lib/server/services/session";
import { multiBatchEnrollmentCommitSchema } from "@/lib/server/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleRoute(
    request,
    async () => {
      const session = await requireAuth(request);
      const body = multiBatchEnrollmentCommitSchema.parse(await request.json());
      return commitMultiBatchEnrollmentJobs(
        session,
        body.jobs,
        request.headers.get("x-request-id") ?? undefined,
      );
    },
    {
      message: "Multi-batch enrollment committed successfully",
    },
  );
}
