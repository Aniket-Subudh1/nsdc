export type CandidateLinkOutcome = "create" | "attach" | "move" | "unchanged" | "error";

export type CandidateLinkRowResult = {
  rowNumber: number;
  sidhCandidateId: string;
  fullName: string;
  outcome: CandidateLinkOutcome;
  message: string;
};

export type CandidateLinkResult = {
  mode: "preview" | "commit";
  totalRows: number;
  counts: Record<CandidateLinkOutcome, number>;
  rows: CandidateLinkRowResult[];
};
