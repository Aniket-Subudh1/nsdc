import mongoose, { type InferSchemaType, type Model } from "mongoose";

const submittedLearnerSchema = new mongoose.Schema(
  {
    candidateId: { type: String, required: true },
    sidhCandidateId: { type: String, required: true },
    trainingStatus: { type: String, enum: ["completed", "dropout"], required: true },
    attendance: { type: Number, required: true },
    result: { type: String, enum: ["Pass", "Fail"], required: true },
    score: { type: Number, required: true },
    grade: { type: String, required: true },
    certified: { type: Boolean, required: true },
    certificateName: { type: String, required: true },
    certificateGeneratedAt: { type: Date, default: null },
  },
  { _id: false },
);

/**
 * Every assessment sent to SIDH, with exactly what was sent for each learner. SIDH closes a batch
 * after the first accepted one and offers no way to read it back, and the request log is shortened
 * and deleted after 90 days, so this is the only lasting record.
 */
const batchAssessmentSubmissionSchema = new mongoose.Schema(
  {
    submissionId: { type: String, required: true, unique: true, index: true },
    batchId: { type: String, required: true, index: true },
    sidhBatchId: { type: String, required: true },
    attemptId: { type: String, required: true },
    /**
     * sending: SIDH is being asked. accepted: SIDH has it. refused: SIDH said no, nothing changed there.
     * unconfirmed: no usable answer, so SIDH may or may not have it.
     */
    status: { type: String, enum: ["sending", "accepted", "refused", "unconfirmed"], required: true },
    message: { type: String, default: null },
    requestedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    submittedByUserId: { type: String, required: true },
    assessmentAgency: { type: String, required: true },
    assessmentDate: { type: String, required: true },
    assessorId: { type: String, required: true },
    assessorName: { type: String, required: true },
    certificationDate: { type: String, required: true },
    certifyingAgency: { type: String, required: true },
    learners: { type: [submittedLearnerSchema], required: true },
  },
  { timestamps: true },
);

batchAssessmentSubmissionSchema.index({ batchId: 1, requestedAt: -1 });
// One at a time per batch, also when two people press Send at the same moment.
batchAssessmentSubmissionSchema.index({ batchId: 1 }, { name: "one_sending_per_batch", partialFilterExpression: { status: "sending" }, unique: true });

export type BatchAssessmentSubmissionDocument = InferSchemaType<typeof batchAssessmentSubmissionSchema>;

export const BatchAssessmentSubmissionModel =
  (mongoose.models.BatchAssessmentSubmission as Model<BatchAssessmentSubmissionDocument> | undefined) ??
  mongoose.model<BatchAssessmentSubmissionDocument>("BatchAssessmentSubmission", batchAssessmentSubmissionSchema);
