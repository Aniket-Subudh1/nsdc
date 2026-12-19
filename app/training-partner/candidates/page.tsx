import { Suspense } from "react";

import CandidatesManager from "@/components/management/candidates-manager";

export default function TrainingPartnerCandidatesPage() {
  return (
    // The manager reads the filters a dashboard link passed in the address.
    <Suspense>
      <CandidatesManager portal="training_partner" />
    </Suspense>
  );
}