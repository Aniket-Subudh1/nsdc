import mongoose, { type InferSchemaType, type Model } from "mongoose";

/** Learner programs added by an admin, on top of the default CANDIDATE_PROGRAM_OPTIONS. */
const learnerProgramSchema = new mongoose.Schema(
  {
    learnerProgramId: {
      type: String,
      required: true,
      unique: true,
    },
    // Saved on learner records, so it cannot be renamed.
    name: {
      type: String,
      required: true,
      trim: true,
    },
    normalizedName: {
      type: String,
      required: true,
      unique: true,
    },
    createdByUserId: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

export type LearnerProgramDocument = InferSchemaType<typeof learnerProgramSchema>;

export const LearnerProgramModel =
  (mongoose.models.LearnerProgram as Model<LearnerProgramDocument> | undefined) ??
  mongoose.model<LearnerProgramDocument>("LearnerProgram", learnerProgramSchema);
