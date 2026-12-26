import mongoose, { type InferSchemaType, type Model } from "mongoose";

import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE } from "@/lib/batch-size";

const batchSchema = new mongoose.Schema(
  {
    batchId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    batchCode: {
      type: String,
      required: true,
      trim: true,
      unique: true,
      index: true,
    },
    batchName: {
      type: String,
      trim: true,
      default: null,
    },
    batchSize: {
      type: Number,
      default: DEFAULT_BATCH_SIZE,
      min: 1,
      max: MAX_BATCH_SIZE,
    },
    courseId: {
      type: String,
      required: true,
      index: true,
    },
    schemeId: {
      type: String,
      required: true,
      index: true,
    },
    centerId: {
      type: String,
      default: "unassigned",
      index: true,
    },
    startDate: {
      type: Date,
      required: true,
      index: true,
    },
    endDate: {
      type: Date,
      required: true,
      index: true,
    },
    assessmentDate: {
      type: Date,
      default: null,
    },
    startTime: {
      type: String,
      default: "09:00",
      trim: true,
    },
    endTime: {
      type: String,
      default: "17:00",
      trim: true,
    },
    trainingHoursPerDay: {
      type: Number,
      default: 8,
    },
    // 0 when learners pay nothing.
    fee: {
      type: Number,
      min: 0,
    },
    status: {
      type: String,
      enum: ["draft", "ready", "active", "completed", "cancelled"],
      default: "draft",
      index: true,
    },
    syncEnabled: {
      type: Boolean,
      default: true,
      index: true,
    },
    allowAssessmentBeforeBatchEnd: {
      type: Boolean,
      default: false,
    },
    allowCandidateOverlap: {
      type: Boolean,
      default: false,
    },
    assessmentEligibilityThreshold: {
      type: Number,
      default: 70,
    },
    candidateCount: {
      type: Number,
      default: 0,
    },
    sidhBatchId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    sidhAssessmentMode: {
      type: String,
      default: "Self",
      trim: true,
    },
    sidhBatchType: {
      type: String,
      default: "Regular",
      trim: true,
    },
    sidhCategoryType: {
      type: String,
      default: "Fee Based",
      trim: true,
    },
    sidhCreatedSource: {
      type: String,
      default: "Created for NSDC Academy Partners",
      trim: true,
    },
    sidhFeePaidBy: {
      type: String,
      default: "Self-Paid",
      trim: true,
    },
    sidhTpId: {
      type: String,
      default: null,
      trim: true,
    },
    createdByUserId: {
      type: String,
      default: null,
    },
    updatedByUserId: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

batchSchema.index({ centerId: 1, status: 1, startDate: 1, endDate: 1 });

export type BatchDocument = InferSchemaType<typeof batchSchema>;

export const BatchModel =
  (mongoose.models.Batch as Model<BatchDocument> | undefined) ??
  mongoose.model<BatchDocument>("Batch", batchSchema);