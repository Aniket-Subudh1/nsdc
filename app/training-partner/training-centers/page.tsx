import { Suspense } from "react";

import TrainingCentersManager from "@/components/management/training-centers-manager";

export default function TrainingPartnerTrainingCentersPage() {
  return (
    // The manager reads the filters a dashboard link passed in the address.
    <Suspense>
      <TrainingCentersManager portal="training_partner" />
    </Suspense>
  );
}