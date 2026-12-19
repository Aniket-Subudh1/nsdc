import { Suspense } from "react";

import TrainingCentersManager from "@/components/management/training-centers-manager";

export default function AdminTrainingCentersPage() {
  return (
    // The manager reads the filters a dashboard link passed in the address.
    <Suspense>
      <TrainingCentersManager portal="admin" />
    </Suspense>
  );
}