import { ApiError, handleRoute } from "@/lib/server/http";
import { createMultiBatchEnrollmentJobsFromWorkbook } from "@/lib/server/services/batch-enrollment-jobs";
import { requireAuth } from "@/lib/server/services/session";
import { batchEnrollmentImportFileSchema, multiBatchEnrollmentBatchIdsSchema } from "@/lib/server/validation";

export const runtime = "nodejs";

function parseBatchIds(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !value.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : value.split(",");
  } catch {
    return value.split(",");
  }
}

export async function POST(request: Request) {
  return handleRoute(
    request,
    async () => {
      const session = await requireAuth(request);
      const formData = await request.formData();
      const file = formData.get("file");

      if (!(file instanceof File)) {
        throw new ApiError(400, "BATCH_ENROLLMENT_FILE_REQUIRED", "Upload the completed learner list");
      }

      batchEnrollmentImportFileSchema.parse({
        fileName: file.name,
        fileSize: file.size,
      });
      const { batchIds } = multiBatchEnrollmentBatchIdsSchema.parse({
        batchIds: parseBatchIds(formData.get("batchIds")),
      });

      return createMultiBatchEnrollmentJobsFromWorkbook(
        session,
        batchIds,
        file.name,
        await file.arrayBuffer(),
        request.headers.get("x-request-id") ?? undefined,
      );
    },
    {
      message: "Multi-batch enrollment workbook staged successfully",
      status: 201,
    },
  );
}
