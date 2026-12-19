import { Suspense } from "react";

import BatchesManager from "@/components/management/batches-manager";

export default function TrainingPartnerBatchesPage() {
  return (
    // The manager reads the filters a dashboard link passed in the address.
    <Suspense>
      <BatchesManager portal="training_partner" />
    </Suspense>
  );
}