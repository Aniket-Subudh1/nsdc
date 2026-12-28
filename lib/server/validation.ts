import {
  CANDIDATE_GENDER_ERROR,
  CANDIDATE_GENDER_OPTIONS,
  CANDIDATE_NAME_PREFIX_ERROR,
  CANDIDATE_NAME_PREFIX_OPTIONS,
  normalizeCandidateProgram,
  normalizeCandidateGender,
  normalizeCandidateNamePrefix,
} from "@/lib/candidate-field-options";
import {
  candidateDistrictError,
  candidateStateError,
  normalizeCandidateDistrict,
  normalizeCandidateState,
  resolveCandidateDistrict,
  resolveCandidateState,
} from "@/lib/candidate-location-options";
import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE } from "@/lib/batch-size";
import { MAX_CERTIFICATES_PER_ZIP } from "@/lib/certificate-zip";
import { normalizeSidhCandidateId, SIDH_CANDIDATE_ID_PATTERN } from "@/lib/sync-problem-guide";
import { CANDIDATE_SYNC_GROUP_FILTERS, CANDIDATE_TRAINING_STATUS_FILTERS } from "@/lib/candidate-sync-groups";
import { COMPLETED_COURSE_LIST_MODES } from "@/lib/completed-course-list-filter";
import { BATCH_FEE_MIN_ERROR, calculateMinimumAssessmentDate, MIN_ASSESSMENT_DATE_ERROR } from "@/lib/sidh-batch-payload";
import { z } from "zod";

import { ROLE_KEYS } from "@/lib/server/rbac";
import { parseUserDateInput } from "@/lib/server/sidh-payload";

export const authPortalSchema = z.enum(["admin", "training_partner"]);
const loginTextSchema = z.preprocess((value) => (typeof value === "string" ? value.trim() : ""), z.string());
const loginPasswordSchema = z.preprocess((value) => (typeof value === "string" ? value : ""), z.string());
const loginPortalSchema = z.preprocess(
  (value) => (value === "admin" || value === "training_partner" ? value : undefined),
  authPortalSchema.optional(),
);
const roleSchema = z.enum(ROLE_KEYS);
const statusSchema = z.enum(["active", "inactive"]);
const approvalStatusSchema = z.enum(["approved", "pending", "rejected", "expired"]);
const jobRoleMappingTypeSchema = z.enum(["QP_NOS", "JOB_ROLE", "HYBRID"]);
const optionalQueryBooleanSchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();
const mobileNumberSchema = z
  .string()
  .trim()
  .regex(/^\d{10}$/, "Mobile number must be a 10 digit value")
  .optional()
  .or(z.literal(""));

const DATE_ERROR = "Enter a real date as day/month/year, for example 10/06/2005";

const userDateSchema = z.preprocess(
  (value) => {
    if (value === null || value === undefined || value === "") {
      return value;
    }

    const parsed = parseUserDateInput(value);
    return parsed || value;
  },
  z.string({ message: DATE_ERROR }).date(DATE_ERROR),
);

const YOUNGEST_LEARNER = 10;
const OLDEST_LEARNER = 100;

/** Says why a real date cannot be a learner's birth date, most often because this year was typed. */
export function describeBirthDateProblem(value: Date, today = new Date()) {
  if (value > today) {
    return "This date of birth is in the future. Check the year";
  }
  const hadBirthday = today.getUTCMonth() * 100 + today.getUTCDate() >= value.getUTCMonth() * 100 + value.getUTCDate();
  const age = today.getUTCFullYear() - value.getUTCFullYear() - (hadBirthday ? 0 : 1);
  return age < YOUNGEST_LEARNER || age > OLDEST_LEARNER ? `This date of birth makes the learner ${age} years old. Check the year` : null;
}

const birthDateSchema = userDateSchema.superRefine((value, ctx) => {
  const problem = describeBirthDateProblem(new Date(`${value}T00:00:00.000Z`));
  if (problem) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  }
});

export const loginSchema = z.object({
  email: loginTextSchema,
  password: loginPasswordSchema,
  portal: loginPortalSchema,
});

export const loginVerifyOtpSchema = z.object({
  email: z.string().trim().email(),
  challengeId: z.string().trim().min(1),
  otp: z.string().trim().regex(/^\d{6}$/, "OTP must be a 6 digit code"),
  portal: authPortalSchema.default("admin"),
});

export const loginResendOtpSchema = z.object({
  email: z.string().trim().email(),
  challengeId: z.string().trim().min(1),
  portal: authPortalSchema.default("admin"),
});

export const forgotPasswordRequestSchema = z.object({
  email: z.string().trim().email(),
  portal: authPortalSchema,
});

export const forgotPasswordResetSchema = z.object({
  email: z.string().trim().email(),
  portal: authPortalSchema,
  otp: z.string().trim().regex(/^\d{6}$/, "OTP must be a 6 digit code"),
  newPassword: z.string().min(8).max(128),
});

export const createUserSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    mobileNumber: mobileNumberSchema,
    role: roleSchema.optional(),
    roles: z.array(roleSchema).min(1).optional(),
    centerIds: z.array(z.string().trim().min(1)).default([]),
    temporaryPassword: z.string().min(8).max(128),
  })
  .superRefine((value, ctx) => {
    if (!value.role && (!value.roles || value.roles.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one role is required",
        path: ["role"],
      });
    }
  });

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().email().optional(),
    mobileNumber: mobileNumberSchema,
    status: z.enum(["active", "inactive"]).optional(),
    mustChangePassword: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  });

export const assignRolesSchema = z.object({
  roles: z.array(roleSchema).min(1),
});

export const assignCentersSchema = z.object({
  centerIds: z.array(z.string().trim().min(1)).default([]),
});

export const createTrainingCenterSchema = z.object({
  centerName: z.string().trim().min(3).max(160),
  centerCode: z.string().trim().min(3).max(60),
  sidhTcId: z.string().trim().optional(),
  district: z.string().trim().min(2).max(120),
  state: z.string().trim().min(2).max(120),
  programIds: z.array(z.string().trim().min(1)).min(1, "At least one program is required"),
  status: statusSchema.default("active"),
});

export const updateTrainingCenterSchema = z
  .object({
    centerName: z.string().trim().min(3).max(160).optional(),
    centerCode: z.string().trim().min(3).max(60).optional(),
    sidhTcId: z.string().trim().optional(),
    district: z.string().trim().min(2).max(120).optional(),
    state: z.string().trim().min(2).max(120).optional(),
    programIds: z.array(z.string().trim().min(1)).min(1).optional(),
    status: statusSchema.optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  });

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});

const listQueryBaseSchema = paginationQuerySchema.extend({
  search: z.string().trim().optional(),
  status: statusSchema.optional(),
});

export const programListQuerySchema = listQueryBaseSchema.extend({
  syncToSidh: optionalQueryBooleanSchema,
});

export const sectorListQuerySchema = listQueryBaseSchema;

export const schemeListQuerySchema = listQueryBaseSchema.extend({
  syncEnabled: optionalQueryBooleanSchema,
});

export const sidhBatchFieldKeySchema = z.enum([
  "assessmentMode",
  "batchType",
  "categoryType",
  "createdSource",
  "feePaidBy",
]);

export const createSidhBatchFieldOptionSchema = z.object({
  field: sidhBatchFieldKeySchema,
  label: z.string().trim().min(1).max(120),
});

export const updateSidhBatchFieldOptionSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
  status: z.enum(["active", "inactive"]).optional(),
});

const RESERVED_LEARNER_PROGRAM_NAMES = new Set(["candidate_registration", "other", "other / not set", "unassigned"]);

export const createLearnerProgramSchema = z.object({
  name: z
    .string()
    .transform((value) => value.trim().replace(/\s+/g, " "))
    .pipe(
      z
        .string()
        .min(2, "Enter a program name")
        .max(60, "Program name can be up to 60 characters")
        // Commas and quotes would break the Program dropdown in the Excel templates.
        .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &()/.+-]*$/u, "Use only letters, numbers, spaces and & ( ) / . + -")
        .refine((value) => !RESERVED_LEARNER_PROGRAM_NAMES.has(value.toLowerCase()), "Choose a different name"),
    ),
});

export const createProgramSchema = z.object({
  name: z.string().trim().min(2).max(160),
  code: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).optional(),
  syncToSidh: z.boolean().default(false),
  skillingCategoryId: z.coerce.number().int().positive().default(1),
  skillingCategoryName: z.string().trim().max(160).optional(),
  skillingCategoryScheme: z.string().trim().max(80).optional(),
  assessmentMode: z.string().trim().optional(),
  batchType: z.string().trim().optional(),
  batchCategoryType: z.string().trim().optional(),
  feePaidBy: z.string().trim().optional(),
  createdSource: z.string().trim().optional(),
  status: statusSchema.default("active"),
});

export const updateProgramSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    code: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    syncToSidh: z.boolean().optional(),
    skillingCategoryId: z.coerce.number().int().positive().optional(),
    skillingCategoryName: z.string().trim().max(160).optional(),
    skillingCategoryScheme: z.string().trim().max(80).optional(),
    assessmentMode: z.string().trim().optional(),
    batchType: z.string().trim().optional(),
    batchCategoryType: z.string().trim().optional(),
    feePaidBy: z.string().trim().optional(),
    createdSource: z.string().trim().optional(),
    status: statusSchema.optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  });

export const createSectorSchema = z.object({
  name: z.string().trim().min(2).max(160),
  code: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).optional(),
  status: statusSchema.default("active"),
});

export const updateSectorSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    code: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    status: statusSchema.optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  });

const optionalDateStringSchema = z.preprocess(
  (value) => {
    if (typeof value !== "string") {
      return value;
    }

    return value.trim() === "" ? undefined : value;
  },
  z.string().date().optional(),
);

export const createSchemeSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    code: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500).optional(),
    status: statusSchema.default("active"),
    syncEnabled: z.boolean().default(false),
    sidhSchemeId: z.string().trim().optional(),
    sidhSchemeReferenceId: z.string().trim().optional(),
    sidhSchemeType: z.string().trim().optional(),
    assessmentMode: z.string().trim().optional(),
    batchType: z.string().trim().optional(),
    batchCategoryType: z.string().trim().optional(),
    createdSource: z.string().trim().optional(),
    fundingType: z.string().trim().optional(),
    beneficiaryType: z.string().trim().optional(),
    validFrom: optionalDateStringSchema,
    validTo: optionalDateStringSchema,
  })
  .superRefine((value, ctx) => {
    if (value.syncEnabled && !value.sidhSchemeId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Sync-enabled schemes require a SIDH Scheme ID",
        path: ["sidhSchemeId"],
      });
    }

    if (value.syncEnabled && !value.sidhSchemeReferenceId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Sync-enabled schemes require a SIDH Scheme Reference ID",
        path: ["sidhSchemeReferenceId"],
      });
    }

    if (
      value.sidhSchemeId &&
      value.sidhSchemeReferenceId &&
      value.sidhSchemeId !== value.sidhSchemeReferenceId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SIDH Scheme ID and Scheme Reference ID must be the same",
        path: ["sidhSchemeReferenceId"],
      });
    }
  });

export const updateSchemeSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    code: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    status: statusSchema.optional(),
    syncEnabled: z.boolean().optional(),
    sidhSchemeId: z.string().trim().optional(),
    sidhSchemeReferenceId: z.string().trim().optional(),
    sidhSchemeType: z.string().trim().optional(),
    assessmentMode: z.string().trim().optional(),
    batchType: z.string().trim().optional(),
    batchCategoryType: z.string().trim().optional(),
    createdSource: z.string().trim().optional(),
    fundingType: z.string().trim().optional(),
    beneficiaryType: z.string().trim().optional(),
    validFrom: optionalDateStringSchema,
    validTo: optionalDateStringSchema,
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  })
  .superRefine((value, ctx) => {
    if (
      value.sidhSchemeId &&
      value.sidhSchemeReferenceId &&
      value.sidhSchemeId !== value.sidhSchemeReferenceId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SIDH Scheme ID and Scheme Reference ID must be the same",
        path: ["sidhSchemeReferenceId"],
      });
    }
  });

// The mode the course has on NSDC_SIDH; blank or null means "use the programme's".
const courseAssessmentModeSchema = z
  .string()
  .trim()
  .max(60)
  .nullable()
  .optional()
  .transform((value) => (value === undefined ? undefined : value || null));

export const createCourseSchema = z
  .object({
    sectorId: z.string().trim().min(1),
    programIds: z.array(z.string().trim().min(1)).default([]),
    schemeIds: z.array(z.string().trim().min(1)).default([]),
    courseName: z.string().trim().min(2).max(200),
    courseCode: z.string().trim().min(1).max(120).optional(),
    internalCourseCode: z.string().trim().min(1).max(120).optional(),
    sidhCourseId: z.string().trim().min(1).max(120).optional(),
    jobRole: z.string().trim().min(1).max(200).optional(),
    associatedQpOrJobRole: z.string().trim().min(1).max(200).optional(),
    nsqfLevel: z.union([z.string().trim().min(1).max(40), z.coerce.number()]),
    trainingPerDayHours: z.coerce.number().positive(),
    totalHours: z.coerce.number().positive().optional(),
    trainingHours: z.coerce.number().positive().optional(),
    gtUploadedDurationHours: z.coerce.number().positive().optional(),
    approvalStatus: approvalStatusSchema.default("pending"),
    approvalDate: optionalDateStringSchema,
    validity: z.coerce.number().positive().optional(),
    validityStartDate: optionalDateStringSchema,
    validityEndDate: z.string().date(),
    shortForm: z.string().trim().min(1).max(40),
    minimumAge: z.coerce.number().int().min(0).default(0),
    price: z.coerce.number().min(0).default(0),
    qpCode: z.string().trim().max(120).optional(),
    jobRoleMappingType: jobRoleMappingTypeSchema.default("JOB_ROLE"),
    status: statusSchema.default("active"),
    assessmentMode: courseAssessmentModeSchema,
  })
  .superRefine((value, ctx) => {
    if (!value.sidhCourseId?.trim() && !value.courseCode?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SIDH course ID from the approved course list is required",
        path: ["sidhCourseId"],
      });
    }

    if (value.validityStartDate && value.validityStartDate > value.validityEndDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Validity end date must be on or after the start date",
        path: ["validityEndDate"],
      });
    }
  });

export const updateCourseSchema = z
  .object({
    sectorId: z.string().trim().min(1).optional(),
    programIds: z.array(z.string().trim().min(1)).optional(),
    schemeIds: z.array(z.string().trim().min(1)).optional(),
    courseName: z.string().trim().min(2).max(200).optional(),
    courseCode: z.string().trim().min(1).max(120).optional(),
    internalCourseCode: z.string().trim().min(1).max(120).optional(),
    sidhCourseId: z.string().trim().min(1).max(120).optional(),
    jobRole: z.string().trim().min(1).max(200).optional(),
    associatedQpOrJobRole: z.string().trim().min(1).max(200).optional(),
    nsqfLevel: z.union([z.string().trim().min(1).max(40), z.coerce.number()]).optional(),
    trainingPerDayHours: z.coerce.number().positive().optional(),
    totalHours: z.coerce.number().positive().optional(),
    trainingHours: z.coerce.number().positive().optional(),
    gtUploadedDurationHours: z.coerce.number().positive().optional(),
    approvalStatus: approvalStatusSchema.optional(),
    approvalDate: optionalDateStringSchema,
    validity: z.coerce.number().positive().optional(),
    validityStartDate: z.string().date().optional(),
    validityEndDate: z.string().date().optional(),
    shortForm: z.string().trim().min(1).max(40).optional(),
    minimumAge: z.coerce.number().int().min(0).optional(),
    price: z.coerce.number().min(0).optional(),
    assessmentMode: courseAssessmentModeSchema,
    qpCode: z.string().trim().min(2).max(120).optional(),
    jobRoleMappingType: jobRoleMappingTypeSchema.optional(),
    status: statusSchema.optional(),
    currentVersion: z.coerce.number().int().positive().optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  });

const courseFilterQueryFields = {
  search: z.string().trim().optional(),
  status: statusSchema.optional(),
  sectorId: z.string().trim().optional(),
  programId: z.string().trim().optional(),
  approvalStatus: approvalStatusSchema.optional(),
  validOn: z.string().date().optional(),
} as const;

export const courseListQuerySchema = paginationQuerySchema.extend(courseFilterQueryFields);

export const courseExportQuerySchema = z.object(courseFilterQueryFields);

export const courseVersionsQuerySchema = z.object({
  courseId: z.string().trim().min(1),
});

const pinCodeSchema = z.string().trim().regex(/^\d{6}$/, "PIN code must be a 6 digit value");
const registrationModeSchema = z.enum(["internal_registration", "existing_sidh_link"]);
const candidateSyncStatusSchema = z.enum(["not_queued", "queued", "processing", "synced", "failed", "manual_review", "linked"]);
// Learner list filter: one sync status, or a group of statuses the dashboards count together.
const candidateSyncFilterSchema = z.enum([...candidateSyncStatusSchema.options, ...CANDIDATE_SYNC_GROUP_FILTERS]);
const candidateTrainingStatusFilterSchema = z.enum(CANDIDATE_TRAINING_STATUS_FILTERS);
const syncJobStatusSchema = z.enum(["queued", "processing", "succeeded", "failed", "manual_review", "dead_letter"]);
const batchStatusSchema = z.enum(["draft", "ready", "active", "completed", "cancelled"]);
const batchSyncStatusSchema = z.enum(["not_synced", "queued", "processing", "synced", "failed", "manual_review", "cancelled"]);
const attendanceUploadStatusSchema = z.enum(["staged", "validated", "committed", "failed"]);
const attendanceStatusSchema = z.enum(["present", "absent"]);
const candidateTrainingStatusSchema = z.enum(["ongoing", "completed", "dropout"]);
const timeSchema = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must use HH:mm format");
const requiredStringSchema = z.string().trim().min(1);
const stringOrNumberIdSchema = z.union([requiredStringSchema, z.coerce.number().int().positive()]);
const yesNoSchema = z.enum(["Yes", "No"]).optional().or(z.literal(""));
const nullableTrimmedStringSchema = z.string().trim().optional().or(z.literal(""));

const candidateAddressSchema = z.object({
  address: nullableTrimmedStringSchema.default(""),
  state: nullableTrimmedStringSchema.default(""),
  district: nullableTrimmedStringSchema.default(""),
  pinCode: z.string().trim().optional().or(z.literal("")).default(""),
  city: nullableTrimmedStringSchema.default(""),
  tehsil: nullableTrimmedStringSchema.default(""),
  constituency: nullableTrimmedStringSchema.default(""),
});

const candidateCommunicationAddressBaseSchema = z.object({
    sameAsPermanent: z.boolean().default(true),
    address: nullableTrimmedStringSchema,
    state: nullableTrimmedStringSchema,
    district: nullableTrimmedStringSchema,
    pinCode: nullableTrimmedStringSchema,
    city: nullableTrimmedStringSchema,
    tehsil: nullableTrimmedStringSchema,
    constituency: nullableTrimmedStringSchema,
  });

const candidateCommunicationAddressSchema = candidateCommunicationAddressBaseSchema.superRefine((value, ctx) => {
    if (value.sameAsPermanent) {
      return;
    }

    const requiredFields = [
      ["address", value.address],
      ["state", value.state],
      ["district", value.district],
      ["pinCode", value.pinCode],
      ["city", value.city],
      ["tehsil", value.tehsil],
      ["constituency", value.constituency],
    ] as const;

    for (const [field, fieldValue] of requiredFields) {
      if (!fieldValue?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Communication address is required when sameAsPermanent is false",
          path: [field],
        });
      }
    }

    if (value.pinCode?.trim() && !/^\d{6}$/.test(value.pinCode.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "PIN code must be a 6 digit value",
        path: ["pinCode"],
      });
    }
  });

const candidatePersonalDetailsBaseSchema = z.object({
    salutation: nullableTrimmedStringSchema,
    fullName: z.string().trim().min(2, "Enter the full name").max(160, "The name can have at most 160 letters"),
    gender: z.string().trim().min(1).max(80),
    dateOfBirth: birthDateSchema,
    maritalStatus: nullableTrimmedStringSchema,
    fathersName: nullableTrimmedStringSchema,
    mothersName: nullableTrimmedStringSchema,
    guardiansName: nullableTrimmedStringSchema,
    religion: nullableTrimmedStringSchema,
    category: nullableTrimmedStringSchema,
    disability: z.boolean().default(false),
    typeOfDisability: nullableTrimmedStringSchema,
    educationLevel: nullableTrimmedStringSchema,
  });

const candidatePersonalDetailsSchema = candidatePersonalDetailsBaseSchema.superRefine((value, ctx) => {
    if (!value.fathersName?.trim() && !value.guardiansName?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Father name or guardian name is required",
        path: ["fathersName"],
      });
    }

    if (value.disability && !value.typeOfDisability?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Disability type is required when disability is yes",
        path: ["typeOfDisability"],
      });
    }
  });

const learnerMobileNumberSchema = z.string().trim().regex(/^[6-9]\d{9}$/, "Mobile number must have 10 digits and start with 6, 7, 8 or 9");

const candidateContactDetailsSchema = z.object({
  email: z.string().trim().email().optional().or(z.literal("")),
  countryCode: z.string().trim().min(1).default("91"),
  mobileNumber: learnerMobileNumberSchema,
});

const candidateNamePrefixSchema = z.preprocess(
  normalizeCandidateNamePrefix,
  z.enum(CANDIDATE_NAME_PREFIX_OPTIONS, { message: CANDIDATE_NAME_PREFIX_ERROR }),
);

const candidateGenderSchema = z.preprocess(
  normalizeCandidateGender,
  z.enum(CANDIDATE_GENDER_OPTIONS, { message: CANDIDATE_GENDER_ERROR }),
);

// Admins can add programs, so the services check the name against the saved list.
const candidateProgramSchema = z.preprocess(normalizeCandidateProgram, z.string().min(1, "Program is required"));

const candidateRegistrationPersonalDetailsSchema = z.object({
  namePrefix: candidateNamePrefixSchema,
  firstName: z.string().trim().min(2, "Enter the full name").max(160, "The name can have at most 160 letters"),
  gender: candidateGenderSchema,
  dob: birthDateSchema,
  fatherName: nullableTrimmedStringSchema,
  guardianName: nullableTrimmedStringSchema,
});

const candidateRegistrationContactDetailsSchema = z.object({
  email: z.string().trim().email("Enter a full email address, or leave it blank").optional().or(z.literal("")),
  phone: learnerMobileNumberSchema,
  countryCode: z.string().trim().regex(/^\+?\d{1,3}$/, "Country code must be a number such as 91").default("91"),
});

function mergeLegacyLocationDetails(value: unknown) {
  if (!value || typeof value !== "object") {
    return value;
  }

  const record = value as Record<string, unknown>;
  const district = record.district ?? record.city;

  return {
    ...record,
    district,
  };
}

const candidateRegistrationLocationDetailsObjectSchema = z.object({
  // As typed: turning an unknown name into nothing here would hide the mistake from the check below.
  state: nullableTrimmedStringSchema.default(""),
  district: nullableTrimmedStringSchema.default(""),
  centerName: nullableTrimmedStringSchema.default(""),
  centerId: z.string().trim().min(1).optional(),
});

const candidateRegistrationLocationDetailsInputSchema = z.preprocess(
  mergeLegacyLocationDetails,
  candidateRegistrationLocationDetailsObjectSchema,
);

function refineCandidateRegistrationLocationDetails<
  T extends {
    state?: string | null;
    district?: string | null;
    centerName?: string | null;
    centerId?: string;
  },
>(schema: z.ZodType<T>) {
  return schema
    .superRefine((value, ctx) => {
      const rawState = String(value.state ?? "").trim();
      const rawDistrict = String(value.district ?? "").trim();
      const normalizedState = resolveCandidateState(rawState);
      const normalizedDistrict = resolveCandidateDistrict(normalizedState || rawState, rawDistrict);

      if (rawState && !normalizedState) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: candidateStateError(rawState),
          path: ["state"],
        });
      }

      if (rawDistrict && !rawState) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "State is required when district is provided",
          path: ["state"],
        });
      }

      if (rawDistrict && normalizedState && !normalizedDistrict) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: candidateDistrictError(normalizedState, rawDistrict),
          path: ["district"],
        });
      }
    })
    .transform((value) => ({
      ...value,
      state: normalizeCandidateState(value.state),
      district: normalizeCandidateDistrict(value.state, value.district),
    }));
}

const candidateRegistrationLocationDetailsSchema = refineCandidateRegistrationLocationDetails(
  candidateRegistrationLocationDetailsInputSchema,
);

const candidateRegistrationReferenceDetailsSchema = z
  .object({
    courseId: z.string().trim().min(1).optional(),
    courseName: z.string().trim().min(1).optional(),
    sectorName: z.string().trim().min(1).optional(),
  })
  .refine((value) => Boolean(value.courseId || value.courseName), {
    message: "Course reference requires a course id or name",
    path: ["courseId"],
  });

const emptyCandidateRegistrationLocationDetails = {
  state: "",
  district: "",
  centerName: "",
};

export const createCandidateRegistrationSchema = z
  .object({
    program: candidateProgramSchema,
    personalDetails: candidateRegistrationPersonalDetailsSchema,
    contactDetails: candidateRegistrationContactDetailsSchema,
    locationDetails: candidateRegistrationLocationDetailsSchema.optional().default(emptyCandidateRegistrationLocationDetails),
    referenceDetails: candidateRegistrationReferenceDetailsSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.personalDetails.fatherName?.trim() && !value.personalDetails.guardianName?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Father name or guardian name is required",
        path: ["personalDetails", "fatherName"],
      });
    }
  });

const candidateIdentityBaseSchema = z.object({
    idType: z.string().trim().max(120).default("UNSPECIFIED"),
    typeOfAlternateId: nullableTrimmedStringSchema,
    aadhaarReferenceNo: nullableTrimmedStringSchema,
    idNumber: nullableTrimmedStringSchema,
  });

const candidateIdentitySchema = candidateIdentityBaseSchema.superRefine((value, ctx) => {
    if ((!value.idType.trim() || /^unspecified$/i.test(value.idType)) && !value.idNumber?.trim() && !value.aadhaarReferenceNo?.trim()) {
      return;
    }

    const usesAadhaar = /aadhaar|adhar/i.test(value.idType);

    if (usesAadhaar && !value.aadhaarReferenceNo?.trim() && !value.idNumber?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Aadhaar reference number or ID number is required for Aadhaar-based identity",
        path: ["aadhaarReferenceNo"],
      });
    }

    if (!usesAadhaar && !value.idNumber?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ID number is required",
        path: ["idNumber"],
      });
    }

    if (/alternate/i.test(value.idType) && !value.typeOfAlternateId?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Alternate ID type is required when alternate ID is selected",
        path: ["typeOfAlternateId"],
      });
    }
  });

const candidateDomicileSchema = z.object({
  state: nullableTrimmedStringSchema.default(""),
  district: nullableTrimmedStringSchema.default(""),
});

const candidateExperienceBaseSchema = z.object({
    trainingStatus: nullableTrimmedStringSchema.default(""),
    previousExperienceSector: nullableTrimmedStringSchema,
    monthsOfPreviousExperience: z.coerce.number().int().min(0).optional().nullable(),
    employed: yesNoSchema,
    employmentStatus: nullableTrimmedStringSchema,
    employmentDetails: nullableTrimmedStringSchema,
    heardAboutUs: nullableTrimmedStringSchema,
  });

const candidateExperienceSchema = candidateExperienceBaseSchema.superRefine((value, ctx) => {
    if (/experienced/i.test(value.trainingStatus)) {
      if (!value.previousExperienceSector?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Previous experience sector is required for experienced candidates",
          path: ["previousExperienceSector"],
        });
      }

      if (value.monthsOfPreviousExperience === null || value.monthsOfPreviousExperience === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Months of previous experience is required for experienced candidates",
          path: ["monthsOfPreviousExperience"],
        });
      }
    }
  });

export const createCandidateSchema = z.object({
  programId: z.string().trim().min(1),
  centerId: z.string().trim().min(1),
  registrationMode: registrationModeSchema.default("internal_registration"),
  personalDetails: candidatePersonalDetailsSchema,
  contactDetails: candidateContactDetailsSchema,
  locationDetails: candidateRegistrationLocationDetailsSchema.optional().default(emptyCandidateRegistrationLocationDetails),
  identity: candidateIdentitySchema,
  domicile: candidateDomicileSchema,
  permanentAddress: candidateAddressSchema,
  communicationAddress: candidateCommunicationAddressSchema,
  experience: candidateExperienceSchema,
});

export const updateCandidateSchema = z
  .object({
    programId: z.string().trim().min(1).optional(),
    centerId: z.string().trim().min(1).optional(),
    registrationMode: registrationModeSchema.optional(),
    personalDetails: candidatePersonalDetailsBaseSchema.partial().optional(),
    contactDetails: candidateContactDetailsSchema.partial().optional(),
    locationDetails: refineCandidateRegistrationLocationDetails(
      z.preprocess(mergeLegacyLocationDetails, candidateRegistrationLocationDetailsObjectSchema.partial()),
    ).optional(),
    identity: candidateIdentityBaseSchema.partial().optional(),
    domicile: candidateDomicileSchema.partial().optional(),
    permanentAddress: candidateAddressSchema.partial().optional(),
    communicationAddress: candidateCommunicationAddressBaseSchema.partial().optional(),
    experience: candidateExperienceBaseSchema.partial().optional(),
    referenceDetails: z.union([candidateRegistrationReferenceDetailsSchema, z.null()]).optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  });

export const linkExistingSidhCandidateSchema = z.object({
  programId: z.string().trim().min(1),
  centerId: z.string().trim().min(1),
  sidhCandidateId: z
    .string()
    .transform(normalizeSidhCandidateId)
    .refine((value) => SIDH_CANDIDATE_ID_PATTERN.test(value), "SIDH Candidate ID must look like CAN_12345678"),
  mobileNumber: learnerMobileNumberSchema,
  fullName: z.string().trim().min(2).max(160),
  dateOfBirth: z.string().date(),
});

export const completedCourseListModeSchema = z.enum(COMPLETED_COURSE_LIST_MODES).default("exclude");

const candidateFilterQueryFields = {
  search: z.string().trim().optional(),
  programId: z.string().trim().optional(),
  centerId: z.string().trim().optional(),
  referenceCourseId: z.string().trim().optional(),
  referenceSectorName: z.string().trim().optional(),
  state: z.string().trim().optional(),
  district: z.string().trim().optional(),
  gender: z.enum(CANDIDATE_GENDER_OPTIONS).optional(),
  syncStatus: candidateSyncFilterSchema.optional(),
  trainingStatus: candidateTrainingStatusFilterSchema.optional(),
  // "only": learners whose NSDC_SIDH ID is also held by another learner record.
  duplicateSidhId: z.enum(["only"]).optional(),
  registrationMode: registrationModeSchema.optional(),
  eligibleForBatchId: z.string().trim().optional(),
  completedCourse: completedCourseListModeSchema,
  registeredFrom: z.string().date().optional(),
  registeredTo: z.string().date().optional(),
} as const;

function validateCandidateRegistrationDateRange(
  value: { registeredFrom?: string; registeredTo?: string },
  ctx: z.RefinementCtx,
) {
  if (value.registeredFrom && value.registeredTo && value.registeredFrom > value.registeredTo) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Registered from date must be on or before registered to date",
      path: ["registeredTo"],
    });
  }
}

export const candidateListQuerySchema = paginationQuerySchema
  .omit({ pageSize: true })
  .extend({
    pageSize: z.coerce.number().int().positive().max(200).default(20),
    ...candidateFilterQueryFields,
  })
  .superRefine(validateCandidateRegistrationDateRange);

export const candidateExportQuerySchema = z
  .object(candidateFilterQueryFields)
  .superRefine(validateCandidateRegistrationDateRange);

const optionalFormStringSchema = z.preprocess(
  (value) => (value === null || value === undefined || value === "" ? undefined : value),
  z.string().trim().min(1).optional(),
);

const optionalRegistrationModeFormSchema = z.preprocess(
  (value) => (value === null || value === undefined || value === "" ? undefined : value),
  registrationModeSchema.optional(),
).transform((value) => value ?? "internal_registration");

export const candidateImportSchema = z.object({
  programId: optionalFormStringSchema,
  centerId: optionalFormStringSchema,
  registrationMode: optionalRegistrationModeFormSchema,
});

export const candidateImportRowsQuerySchema = paginationQuerySchema.extend({
  status: z.string().trim().optional(),
  sectorName: z.string().trim().optional(),
  courseName: z.string().trim().optional(),
});

export const commitCandidateImportSchema = z.object({
  sectorName: z.string().trim().min(1).optional(),
  courseName: z.string().trim().min(1).optional(),
});

export const bulkQueueCandidateSyncSchema = z.object({
  candidateIds: z.array(z.string().trim().min(1)).min(1).max(5000),
});

export const syncJobsQuerySchema = paginationQuerySchema.extend({
  entityType: z.enum(["candidate"]).optional(),
  status: syncJobStatusSchema.optional(),
});

export const processSyncJobsSchema = z.object({
  limit: z.coerce.number().int().positive().max(5000).default(25),
});

export const replaySyncJobsSchema = z.object({
  limit: z.coerce.number().int().positive().max(5000).default(100),
  syncJobIds: z.array(z.string().trim().min(1)).max(5000).optional(),
});

const batchCandidateIdsSchema = z
  .array(z.string().trim().min(1))
  .max(MAX_BATCH_SIZE, `Batch size must never exceed ${MAX_BATCH_SIZE} candidates`)
  .superRefine((value, ctx) => {
    const seen = new Set<string>();

    value.forEach((candidateId, index) => {
      const normalized = candidateId.trim();

      if (seen.has(normalized)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Candidate can only be added to a batch once",
          path: [index],
        });
      }

      seen.add(normalized);
    });
  });

export const createBatchSchema = z
  .object({
    batchCode: z.string().trim().min(2).max(80),
    batchName: z.string().trim().min(2).max(160).optional().or(z.literal("")),
    batchSize: z.coerce.number().int().min(1).max(MAX_BATCH_SIZE).default(DEFAULT_BATCH_SIZE),
    courseId: z.string().trim().min(1),
    schemeId: z.string().trim().min(1),
    centerId: z.string().trim().min(1).optional(),
    startDate: userDateSchema,
    endDate: userDateSchema,
    assessmentDate: userDateSchema,
    startTime: timeSchema.default("09:00"),
    endTime: timeSchema.default("17:00"),
    trainingHoursPerDay: z.coerce.number().int().positive().max(24).default(8),
    fee: z.coerce.number().min(0, BATCH_FEE_MIN_ERROR),
    status: batchStatusSchema.default("draft"),
    syncEnabled: z.boolean().default(true),
    allowAssessmentBeforeBatchEnd: z.boolean().default(false),
    allowCandidateOverlap: z.boolean().default(false),
    assessmentEligibilityThreshold: z.coerce.number().int().min(0).max(100).default(70),
    candidateIds: batchCandidateIdsSchema.default([]),
    assessmentMode: z.string().trim().min(1).optional(),
    batchType: z.string().trim().min(1).optional(),
    categoryType: z.string().trim().min(1).optional(),
    createdSource: z.string().trim().min(1).optional(),
    feePaidBy: z.string().trim().min(1).optional(),
    tpId: z.string().trim().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.endDate < value.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Batch start date must be before end date",
        path: ["endDate"],
      });
    }

    if (value.assessmentDate && value.endDate && value.assessmentDate < calculateMinimumAssessmentDate(value.endDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: MIN_ASSESSMENT_DATE_ERROR,
        path: ["assessmentDate"],
      });
    }

    if (value.syncEnabled && !value.centerId?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Training center is required when SIDH sync is enabled",
        path: ["centerId"],
      });
    }
  });

export const updateBatchSchema = z
  .object({
    batchCode: z.string().trim().min(2).max(80).optional(),
    batchName: z.string().trim().min(2).max(160).optional().or(z.literal("")),
    batchSize: z.coerce.number().int().min(1).max(MAX_BATCH_SIZE).optional(),
    courseId: z.string().trim().min(1).optional(),
    schemeId: z.string().trim().min(1).optional(),
    centerId: z.string().trim().min(1).optional(),
    startDate: userDateSchema.optional(),
    endDate: userDateSchema.optional(),
    assessmentDate: userDateSchema.optional(),
    startTime: timeSchema.optional(),
    endTime: timeSchema.optional(),
    trainingHoursPerDay: z.coerce.number().int().positive().max(24).optional(),
    fee: z.coerce.number().min(0, BATCH_FEE_MIN_ERROR).optional(),
    status: batchStatusSchema.optional(),
    syncEnabled: z.boolean().optional(),
    allowAssessmentBeforeBatchEnd: z.boolean().optional(),
    allowCandidateOverlap: z.boolean().optional(),
    assessmentEligibilityThreshold: z.coerce.number().int().min(0).max(100).optional(),
    assessmentMode: z.string().trim().min(1).optional(),
    batchType: z.string().trim().min(1).optional(),
    categoryType: z.string().trim().min(1).optional(),
    createdSource: z.string().trim().min(1).optional(),
    feePaidBy: z.string().trim().min(1).optional(),
    tpId: z.string().trim().min(1).optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "At least one field is required",
  })
  .superRefine((value, ctx) => {
    if (value.startDate && value.endDate && value.endDate < value.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Batch start date must be before end date",
        path: ["endDate"],
      });
    }

    if (value.assessmentDate && value.endDate && value.assessmentDate < calculateMinimumAssessmentDate(value.endDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: MIN_ASSESSMENT_DATE_ERROR,
        path: ["assessmentDate"],
      });
    }
  });

export const batchListQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().optional(),
  courseId: z.string().trim().optional(),
  schemeId: z.string().trim().optional(),
  centerId: z.string().trim().optional(),
  status: batchStatusSchema.optional(),
  syncStatus: batchSyncStatusSchema.optional(),
  syncEnabled: optionalQueryBooleanSchema,
});

export const addCandidatesToBatchSchema = z.object({
  candidateIds: batchCandidateIdsSchema.min(1),
});

export const createBatchEnrollmentJobSchema = z.object({
  candidateIds: batchCandidateIdsSchema.min(1),
});

export const batchEnrollmentImportFileSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .regex(/\.xlsx$/i, "Upload an .xlsx learner list downloaded for this batch"),
  fileSize: z.coerce.number().int().positive().max(10 * 1024 * 1024, "Enrollment workbook must not exceed 10 MB"),
});

export const multiBatchEnrollmentBatchIdsSchema = z.object({
  batchIds: z.array(z.string().trim().min(1)).min(1).max(200),
});

export const multiBatchEnrollmentCommitSchema = z.object({
  jobs: z
    .array(
      z.object({
        batchId: z.string().trim().min(1),
        enrollmentJobId: z.string().trim().min(1),
      }),
    )
    .min(1)
    .max(200),
});

export const batchSyncRequestSchema = z.object({
  /** SIDH gave no clear answer before, and someone checked its portal: the batch is not there. */
  confirmedNotOnSidh: z.boolean().optional(),
  forceResync: z.boolean().default(false),
});

export const linkBatchToSidhSchema = z.object({
  sidhBatchId: stringOrNumberIdSchema,
});

export const enrollmentSyncRequestSchema = z.object({
  candidateIds: z.array(z.string().trim().min(1)).optional(),
  forceResync: z.boolean().default(false),
});

export const trainingAssessmentSubmissionSchema = z.object({
  batchId: stringOrNumberIdSchema.optional(),
  candidates: z
    .array(
      z.object({
        candidateID: requiredStringSchema,
        trainingDetails: z.object({
          trainingStatus: requiredStringSchema,
          // Not coerced: a blank would become 0 and be sent as real attendance.
          attendance: z.number().int().min(0).max(100),
        }),
        assessmentDetails: z.object({
          assessmentStatus: requiredStringSchema,
          assessmentPercentage: z.number().int().min(0).max(100),
          grade: requiredStringSchema.optional(),
          assessmentDataUploadedOn: userDateSchema,
          assessmentAgency: requiredStringSchema.default("Self"),
          assessorID: requiredStringSchema,
          assessorName: requiredStringSchema,
        }),
        certificationDetails: z.object({
          certificationName: requiredStringSchema,
          isCertified: z.boolean(),
          certifyingAgency: requiredStringSchema,
          certificationDate: userDateSchema,
        }),
      }),
    )
    .min(1),
});

export const certificateGenerationRequestSchema = z
  .object({
    candidateId: requiredStringSchema.optional(),
    userName: requiredStringSchema.optional(),
  })
  .refine((value) => value.candidateId || value.userName, {
    message: "candidateId or userName is required",
    path: ["candidateId"],
  });

export const certificateDownloadQuerySchema = z.object({
  candidateId: requiredStringSchema,
  type: requiredStringSchema.default("externalcertificate"),
});

export const certificateZipRequestSchema = z.object({
  candidateIds: z
    .array(requiredStringSchema)
    .min(1, "Choose at least one learner")
    .max(MAX_CERTIFICATES_PER_ZIP, `One zip can hold up to ${MAX_CERTIFICATES_PER_ZIP} certificates`),
  type: requiredStringSchema.default("externalcertificate"),
});

export const attendanceImportFormSchema = z.object({
  batchId: z.string().trim().min(1),
});

export const attendanceImportRowSchema = z.object({
  candidateId: z.string().trim().min(1),
  attendanceDate: userDateSchema,
  attendanceStatus: attendanceStatusSchema,
  trainingStatus: candidateTrainingStatusSchema.optional(),
});

export const attendanceCommitSchema = z.object({
  overwriteExisting: z.boolean().default(false),
});

export type CreateCandidateInput = z.infer<typeof createCandidateSchema>;
export type CreateCandidateRegistrationInput = z.infer<typeof createCandidateRegistrationSchema>;
export type UpdateCandidateInput = z.infer<typeof updateCandidateSchema>;
export type LinkExistingSidhCandidateInput = z.infer<typeof linkExistingSidhCandidateSchema>;
export type CandidateListQuery = z.infer<typeof candidateListQuerySchema>;
export type CandidateExportQuery = z.infer<typeof candidateExportQuerySchema>;
export type CourseExportQuery = z.infer<typeof courseExportQuerySchema>;
export type CandidateImportInput = z.infer<typeof candidateImportSchema>;
export type CandidateImportRowsQuery = z.infer<typeof candidateImportRowsQuerySchema>;
export type CommitCandidateImportInput = z.infer<typeof commitCandidateImportSchema>;
export type BulkQueueCandidateSyncInput = z.infer<typeof bulkQueueCandidateSyncSchema>;
export type SyncJobsQuery = z.infer<typeof syncJobsQuerySchema>;
export type ProcessSyncJobsInput = z.infer<typeof processSyncJobsSchema>;
export type BatchStatus = z.infer<typeof batchStatusSchema>;
export type BatchSyncStatus = z.infer<typeof batchSyncStatusSchema>;
export type AttendanceUploadStatus = z.infer<typeof attendanceUploadStatusSchema>;
export type AttendanceStatus = z.infer<typeof attendanceStatusSchema>;
export type CandidateTrainingStatus = z.infer<typeof candidateTrainingStatusSchema>;
export type CreateBatchInput = z.infer<typeof createBatchSchema>;
export type UpdateBatchInput = z.infer<typeof updateBatchSchema>;
export type BatchListQuery = z.infer<typeof batchListQuerySchema>;
export type AddCandidatesToBatchInput = z.infer<typeof addCandidatesToBatchSchema>;
export type CreateBatchEnrollmentJobInput = z.infer<typeof createBatchEnrollmentJobSchema>;
export type MultiBatchEnrollmentBatchIdsInput = z.infer<typeof multiBatchEnrollmentBatchIdsSchema>;
export type MultiBatchEnrollmentCommitInput = z.infer<typeof multiBatchEnrollmentCommitSchema>;
export type BatchSyncRequestInput = z.infer<typeof batchSyncRequestSchema>;
export type LinkBatchToSidhInput = z.infer<typeof linkBatchToSidhSchema>;
export type EnrollmentSyncRequestInput = z.infer<typeof enrollmentSyncRequestSchema>;
export type TrainingAssessmentSubmissionInput = z.infer<typeof trainingAssessmentSubmissionSchema>;
export type CertificateGenerationRequestInput = z.infer<typeof certificateGenerationRequestSchema>;
export type CertificateDownloadQueryInput = z.infer<typeof certificateDownloadQuerySchema>;
export type CertificateZipRequestInput = z.infer<typeof certificateZipRequestSchema>;
export type AttendanceImportFormInput = z.infer<typeof attendanceImportFormSchema>;
export type AttendanceImportRowInput = z.infer<typeof attendanceImportRowSchema>;
export type AttendanceCommitInput = z.infer<typeof attendanceCommitSchema>;