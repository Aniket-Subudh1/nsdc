import { ApiError, handleRoute } from "@/lib/server/http";
import { createBatchEnrollmentJobFromWorkbook } from "@/lib/server/services/batch-enrollment-jobs";
import { requireAuth } from "@/lib/server/services/session";
import { batchEnrollmentImportFileSchema } from "@/lib/server/validation";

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
      const formData = await request.formData();
      const file = formData.get("file");

      if (!(file instanceof File)) {
        throw new ApiError(400, "BATCH_ENROLLMENT_FILE_REQUIRED", "Upload the completed learner list");
      }

      batchEnrollmentImportFileSchema.parse({
        fileName: file.name,
        fileSize: file.size,
      });

      return createBatchEnrollmentJobFromWorkbook(
        session,
        batchId,
        file.name,
        await file.arrayBuffer(),
        request.headers.get("x-request-id") ?? undefined,
        { retargetToSelectedBatch: formData.get("retargetToSelectedBatch") === "true" },
      );
    },
    {
      message: "Batch enrollment workbook staged successfully",
      status: 201,
    },
  );
}
