import { Suspense } from "react";

import BatchesManager from "@/components/management/batches-manager";

export default function AdminBatchesPage() {
  return (
    // The manager reads the filters a dashboard link passed in the address.
    <Suspense>
      <BatchesManager portal="admin" />
    </Suspense>
  );
}