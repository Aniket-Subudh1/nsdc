import {
  parseUserDateInput,
  toSidhDate,
  toSidhDateTime,
} from "@/lib/server/sidh-payload";
import type {
  BatchCreationPayload,
  CandidateRegistrationPayload,
  TrainingAssessmentPayload,
} from "@/lib/server/services/sidh-connector";

function toSidhDateField(value: string) {
  return toSidhDate(value);
}

function toSidhDateTimeField(value: string) {
  return toSidhDateTime(value);
}

export function normalizeCandidateRegistrationPayload(payload: CandidateRegistrationPayload): CandidateRegistrationPayload {
  return {
    ...payload,
    PersonalDetails: {
      ...payload.PersonalDetails,
      DOB: toSidhDateField(payload.PersonalDetails.DOB),
    },
  };
}

export function normalizeBatchCreationPayload(payload: BatchCreationPayload): BatchCreationPayload {
  return {
    ...payload,
    assessmentEndDate: toSidhDateField(payload.assessmentEndDate),
    assessmentStartDate: toSidhDateField(payload.assessmentStartDate),
    batchEndDate: toSidhDateField(payload.batchEndDate),
    batchEndTime: toSidhDateTimeField(payload.batchEndTime),
    batchStartDate: toSidhDateField(payload.batchStartDate),
    batchStartTime: toSidhDateTimeField(payload.batchStartTime),
  };
}

/** SIDH takes only these. Anything else must stop the submission: it can never be corrected there. */
function toSidhTrainingStatus(value: string) {
  switch (value.trim().toLowerCase()) {
    case "completed":
      return "Completed";
    case "dropout":
      return "Dropout";
    default:
      throw new Error(`"${value}" is not a training status SIDH accepts`);
  }
}

function toSidhAssessmentStatus(value: string) {
  switch (value.trim().toLowerCase()) {
    case "pass":
      return "Pass";
    case "fail":
      return "Fail";
    default:
      throw new Error(`"${value}" is not an assessment result SIDH accepts`);
  }
}

export function normalizeTrainingAssessmentPayload(payload: TrainingAssessmentPayload): TrainingAssessmentPayload {
  return {
    ...payload,
    candidates: payload.candidates.map((candidate) => ({
      ...candidate,
      assessmentDetails: {
        ...candidate.assessmentDetails,
        assessmentDataUploadedOn: toSidhDateField(candidate.assessmentDetails.assessmentDataUploadedOn),
        assessmentStatus: toSidhAssessmentStatus(candidate.assessmentDetails.assessmentStatus),
      },
      certificationDetails: {
        ...candidate.certificationDetails,
        certificationDate: toSidhDateField(candidate.certificationDetails.certificationDate),
      },
      trainingDetails: {
        ...candidate.trainingDetails,
        trainingStatus: toSidhTrainingStatus(candidate.trainingDetails.trainingStatus),
      },
    })),
  };
}

export { parseUserDateInput, toSidhDate, toSidhDateTime };
