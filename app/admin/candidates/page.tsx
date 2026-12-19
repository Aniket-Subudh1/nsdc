import { Suspense } from "react";

import CandidatesManager from "@/components/management/candidates-manager";

export default function AdminCandidatesPage() {
  return (
    // The manager reads the filters a dashboard link passed in the address.
    <Suspense>
      <CandidatesManager portal="admin" />
    </Suspense>
  );
}