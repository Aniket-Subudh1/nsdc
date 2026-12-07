import { z } from "zod";

import { ApiError, handleRoute } from "@/lib/server/http";
import { bulkLinkExistingSidhCandidates } from "@/lib/server/services/candidate-sidh-link";
import { requireAuth } from "@/lib/server/services/session";

export const runtime = "nodejs";

const modeSchema = z.enum(["preview", "commit"]);

export async function POST(request: Request) {
  return handleRoute(
    request,
    async () => {
      const session = await requireAuth(request);
      const formData = await request.formData();
      const file = formData.get("file");

      if (!(file instanceof File)) {
        throw new ApiError(400, "FILE_REQUIRED", "Choose an Excel file to upload");
      }

      return bulkLinkExistingSidhCandidates(
        session,
        await file.arrayBuffer(),
        modeSchema.parse(formData.get("mode")),
        request.headers.get("x-request-id") ?? undefined,
      );
    },
    {
      message: "Learner link file processed",
    },
  );
}
