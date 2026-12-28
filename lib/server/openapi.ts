import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE } from "@/lib/batch-size";
import { MAX_CERTIFICATES_PER_ZIP, MISSING_CERTIFICATES_FILE } from "@/lib/certificate-zip";

const jsonContent = (schema: Record<string, unknown>) => ({
  "application/json": {
    schema,
  },
});

const successSchema = (dataSchema: Record<string, unknown>, metaSchema?: Record<string, unknown>) => ({
  type: "object",
  required: ["success", "message", "data"],
  properties: {
    success: { type: "boolean", enum: [true] },
    message: { type: "string" },
    data: dataSchema,
    meta: metaSchema ?? { type: "object", nullable: true },
  },
});

const successResponse = (description: string, dataSchema: Record<string, unknown>, metaSchema?: Record<string, unknown>) => ({
  description,
  content: jsonContent(successSchema(dataSchema, metaSchema)),
});

const errorResponse = (description: string) => ({
  description,
  content: jsonContent({ $ref: "#/components/schemas/ApiError" }),
});

const ref = (name: string) => ({
  $ref: `#/components/schemas/${name}`,
});

/** Optional filters of a list or report. The first of a paged overview, `section`, is required. */
const queryParameters = (names: string[]) =>
  names.map((name) => ({ name, in: "query", required: name === "section", schema: { type: ["page", "pageSize"].includes(name) ? "integer" : "string" } }));

export function getOpenApiDocument() {
  return {
    openapi: "3.0.3",
    info: {
      title: "Gram Tarang- NSDC Skill Training Platform API",
      version: "0.6.0",
      description:
        "Authentication, master data, candidate intake, sync processing, batch operations, enrollment management, and attendance ingestion for the Gram Tarang- NSDC Skill Training Platform.",
    },
    servers: [{ url: "/api/v1" }],
    tags: [
      { name: "Auth", description: "Authentication, session, and password reset endpoints" },
      { name: "Admin Users", description: "Scoped internal user management endpoints" },
      { name: "Masters", description: "Program, sector, scheme, course, and training-center master data endpoints" },
      { name: "Candidates", description: "Candidate CRUD, SIDH linking, import staging, and sync queueing endpoints" },
      { name: "Batches", description: "Batch CRUD, candidate alignment, SIDH batch sync, and enrollment sync endpoints" },
      { name: "Attendance", description: "Attendance import staging, commit, and summary endpoints" },
      { name: "Sync Jobs", description: "Operator-facing sync queue visibility and retry endpoints" },
      { name: "Reference Data", description: "Normalized candidate dropdown and enum endpoints" },
      { name: "Dashboard", description: "Operator dashboard summary endpoints" },
      { name: "Health", description: "Service liveness and readiness checks" },
      { name: "Docs", description: "OpenAPI and API documentation endpoints" },
    ],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "nsdc_access_token",
          description: "HttpOnly session cookie issued after successful login",
        },
      },
      parameters: {
        UserId: {
          name: "userId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Internal NSDC user identifier",
          example: "usr_0a1b2c3d4e5f6g7h",
        },
        Page: {
          name: "page",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, default: 1 },
          description: "1-based page number",
        },
        PageSize: {
          name: "pageSize",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
          description: "Number of rows per page",
        },
        CandidateId: {
          name: "candidateId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Internal candidate identifier",
          example: "cand_0a1b2c3d4e5f6g7h",
        },
        ImportJobId: {
          name: "jobId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Candidate import job identifier",
          example: "imp_0a1b2c3d4e5f6g7h",
        },
        BatchId: {
          name: "batchId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Internal batch identifier",
          example: "bat_0a1b2c3d4e5f6g7h",
        },
        AttendanceImportJobId: {
          name: "jobId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Attendance import job identifier",
          example: "attup_0a1b2c3d4e5f6g7h",
        },
        BatchEnrollmentJobId: {
          name: "jobId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Batch enrollment job identifier",
          example: "bejob_0a1b2c3d4e5f6g7h",
        },
        SyncJobId: {
          name: "jobId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Sync job identifier",
          example: "sync_0a1b2c3d4e5f6g7h",
        },
      },
      schemas: {
        ApiErrorDetail: {
          type: "object",
          required: ["message"],
          properties: {
            field: { type: "string", nullable: true },
            message: { type: "string" },
          },
        },
        ApiError: {
          type: "object",
          required: ["success", "message", "errorCode", "errors"],
          properties: {
            success: { type: "boolean", enum: [false] },
            message: { type: "string" },
            errorCode: { type: "string" },
            errors: {
              type: "array",
              items: ref("ApiErrorDetail"),
            },
          },
        },
        AuthPortal: {
          type: "string",
          enum: ["admin", "training_partner"],
        },
        RoleKey: {
          type: "string",
          enum: [
            "platform_admin",
            "training_partner_admin",
            "center_manager",
            "trainer_data_entry",
            "auditor_viewer",
          ],
        },
        PermissionKey: {
          type: "string",
          enum: [
            "auth:login",
            "auth:logout",
            "auth:me",
            "users:read",
            "users:write",
            "users:assign_roles",
            "users:assign_centers",
            "masters:read",
            "masters:write",
            "centers:read",
            "centers:write",
            "candidates:read",
            "candidates:write",
            "batches:read",
            "batches:write",
            "batches:sync",
            "attendance:read",
            "attendance:write",
            "sync:read",
            "sync:write",
            "reference-data:read",
            "audit:read",
          ],
        },
        User: {
          type: "object",
          required: [
            "id",
            "name",
            "email",
            "mobileNumber",
            "roles",
            "role",
            "centerIds",
            "status",
            "mustChangePassword",
            "lastLoginAt",
          ],
          properties: {
            id: { type: "string", example: "usr_0a1b2c3d4e5f6g7h" },
            name: { type: "string", example: "Platform Admin" },
            email: { type: "string", format: "email", example: "admin@example.com" },
            mobileNumber: { type: "string", nullable: true, example: "9876543210" },
            roles: { type: "array", items: ref("RoleKey") },
            role: ref("RoleKey"),
            centerIds: { type: "array", items: { type: "string" } },
            status: { type: "string", enum: ["active", "inactive"] },
            mustChangePassword: { type: "boolean" },
            lastLoginAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        LoginRequest: {
          type: "object",
          required: ["email", "password"],
          properties: {
            email: { type: "string", format: "email" },
            password: { type: "string", format: "password", minLength: 8 },
            portal: ref("AuthPortal"),
          },
        },
        LoginResponseData: {
          type: "object",
          required: ["user", "accessToken", "permissions", "redirectPath"],
          properties: {
            user: ref("User"),
            accessToken: { type: "string" },
            permissions: { type: "array", items: ref("PermissionKey") },
            redirectPath: { type: "string", example: "/admin/dashboard" },
          },
        },
        LoginOtpChallengeData: {
          type: "object",
          required: ["requiresOtp", "challengeId", "maskedEmail"],
          properties: {
            requiresOtp: { type: "boolean", example: true },
            challengeId: { type: "string", example: "lch_01h2x3y4z5" },
            maskedEmail: { type: "string", example: "a****@example.com" },
          },
        },
        LoginVerifyOtpRequest: {
          type: "object",
          required: ["email", "challengeId", "otp"],
          properties: {
            email: { type: "string", format: "email" },
            challengeId: { type: "string" },
            otp: { type: "string", pattern: "^[0-9]{6}$", example: "123456" },
            portal: ref("AuthPortal"),
          },
        },
        LoginResendOtpRequest: {
          type: "object",
          required: ["email", "challengeId"],
          properties: {
            email: { type: "string", format: "email" },
            challengeId: { type: "string" },
            portal: ref("AuthPortal"),
          },
        },
        AuthMeData: {
          type: "object",
          required: ["user", "permissions"],
          properties: {
            user: ref("User"),
            permissions: { type: "array", items: ref("PermissionKey") },
          },
        },
        ForgotPasswordRequest: {
          type: "object",
          required: ["email", "portal"],
          properties: {
            email: { type: "string", format: "email" },
            portal: ref("AuthPortal"),
          },
        },
        ForgotPasswordResetRequest: {
          type: "object",
          required: ["email", "portal", "otp", "newPassword"],
          properties: {
            email: { type: "string", format: "email" },
            portal: ref("AuthPortal"),
            otp: { type: "string", pattern: "^[0-9]{6}$", example: "123456" },
            newPassword: { type: "string", format: "password", minLength: 8 },
          },
        },
        MessageData: {
          type: "object",
          required: ["message"],
          properties: {
            message: { type: "string" },
          },
        },
        PasswordResetResponseData: {
          type: "object",
          required: ["message", "redirectPath"],
          properties: {
            message: { type: "string" },
            redirectPath: { type: "string", example: "/admin/login" },
          },
        },
        PaginationMeta: {
          type: "object",
          required: ["page", "pageSize", "total"],
          properties: {
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
            total: { type: "integer", minimum: 0 },
          },
        },
        CreateUserRequest: {
          type: "object",
          required: ["name", "email", "temporaryPassword"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            email: { type: "string", format: "email" },
            mobileNumber: { type: "string", pattern: "^[0-9]{10}$" },
            role: ref("RoleKey"),
            roles: { type: "array", items: ref("RoleKey") },
            centerIds: { type: "array", items: { type: "string" } },
            temporaryPassword: { type: "string", format: "password", minLength: 8 },
          },
        },
        UpdateUserRequest: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            email: { type: "string", format: "email" },
            mobileNumber: { type: "string", pattern: "^[0-9]{10}$" },
            status: { type: "string", enum: ["active", "inactive"] },
            mustChangePassword: { type: "boolean" },
          },
        },
        AssignRolesRequest: {
          type: "object",
          required: ["roles"],
          properties: {
            roles: { type: "array", minItems: 1, items: ref("RoleKey") },
          },
        },
        AssignCentersRequest: {
          type: "object",
          required: ["centerIds"],
          properties: {
            centerIds: { type: "array", items: { type: "string" } },
          },
        },
        UserListData: {
          type: "object",
          required: ["items", "total", "page", "pageSize"],
          properties: {
            items: { type: "array", items: ref("User") },
            total: { type: "integer", minimum: 0 },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        TrainingCenter: {
          type: "object",
          required: [
            "id",
            "centerId",
            "centerName",
            "centerCode",
            "sidhTcId",
            "district",
            "state",
            "programIds",
            "verifiedForSidh",
            "verifiedAt",
            "status",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string", example: "tc_0a1b2c3d4e5f6g7h" },
            centerId: { type: "string" },
            centerName: { type: "string", example: "Gram Tarang Skill Training Center Jharsuguda" },
            centerCode: { type: "string", example: "GTET-JSG-001" },
            sidhTcId: { type: "string", nullable: true, example: "TC164648" },
            district: { type: "string", example: "Jharsuguda" },
            state: { type: "string", example: "ODISHA" },
            programIds: { type: "array", items: { type: "string" } },
            verifiedForSidh: { type: "boolean" },
            verifiedAt: { type: "string", nullable: true, format: "date-time" },
            status: { type: "string", enum: ["active", "inactive"] },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        CreateTrainingCenterRequest: {
          type: "object",
          required: ["centerName", "centerCode", "district", "state", "programIds"],
          properties: {
            centerName: { type: "string", minLength: 3, maxLength: 160 },
            centerCode: { type: "string", minLength: 3, maxLength: 60 },
            sidhTcId: { type: "string" },
            district: { type: "string", minLength: 2, maxLength: 120 },
            state: { type: "string", minLength: 2, maxLength: 120 },
            programIds: { type: "array", minItems: 1, items: { type: "string" } },
            status: { type: "string", enum: ["active", "inactive"] },
          },
        },
        UpdateTrainingCenterRequest: {
          type: "object",
          minProperties: 1,
          properties: {
            centerName: { type: "string", minLength: 3, maxLength: 160 },
            centerCode: { type: "string", minLength: 3, maxLength: 60 },
            sidhTcId: { type: "string" },
            district: { type: "string", minLength: 2, maxLength: 120 },
            state: { type: "string", minLength: 2, maxLength: 120 },
            programIds: { type: "array", minItems: 1, items: { type: "string" } },
            status: { type: "string", enum: ["active", "inactive"] },
          },
        },
        TrainingCenterListData: {
          type: "object",
          required: ["items", "total", "page", "pageSize"],
          properties: {
            items: { type: "array", items: ref("TrainingCenter") },
            total: { type: "integer", minimum: 0 },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        Program: {
          type: "object",
          required: ["id", "programId", "name", "code", "description", "syncToSidh", "verifiedForSidh", "verifiedAt", "status", "createdAt", "updatedAt"],
          properties: {
            id: { type: "string" },
            programId: { type: "string" },
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string", nullable: true },
            syncToSidh: { type: "boolean" },
            verifiedForSidh: { type: "boolean" },
            verifiedAt: { type: "string", nullable: true, format: "date-time" },
            status: { type: "string", enum: ["active", "inactive"] },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        ProgramListData: {
          type: "object",
          required: ["items", "total", "page", "pageSize"],
          properties: {
            items: { type: "array", items: ref("Program") },
            total: { type: "integer", minimum: 0 },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        CreateProgramRequest: {
          type: "object",
          required: ["name", "code"],
          properties: {
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string" },
            syncToSidh: { type: "boolean" },
            status: { type: "string", enum: ["active", "inactive"] },
          },
        },
        UpdateProgramRequest: {
          type: "object",
          properties: {
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string" },
            syncToSidh: { type: "boolean" },
            status: { type: "string", enum: ["active", "inactive"] },
          },
        },
        Sector: {
          type: "object",
          required: ["id", "sectorId", "name", "code", "description", "status", "createdAt", "updatedAt"],
          properties: {
            id: { type: "string" },
            sectorId: { type: "string" },
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string", nullable: true },
            status: { type: "string", enum: ["active", "inactive"] },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        SectorListData: {
          type: "object",
          required: ["items", "total", "page", "pageSize"],
          properties: {
            items: { type: "array", items: ref("Sector") },
            total: { type: "integer", minimum: 0 },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        CreateSectorRequest: {
          type: "object",
          required: ["name", "code"],
          properties: {
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string" },
            status: { type: "string", enum: ["active", "inactive"] },
          },
        },
        UpdateSectorRequest: {
          type: "object",
          properties: {
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string" },
            status: { type: "string", enum: ["active", "inactive"] },
          },
        },
        Scheme: {
          type: "object",
          required: ["id", "schemeId", "name", "code", "description", "status", "syncEnabled", "verifiedForSidh", "verifiedAt", "sidhSchemeId", "fundingType", "beneficiaryType", "validFrom", "validTo", "createdAt", "updatedAt"],
          properties: {
            id: { type: "string" },
            schemeId: { type: "string" },
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string", nullable: true },
            status: { type: "string", enum: ["active", "inactive"] },
            syncEnabled: { type: "boolean" },
            verifiedForSidh: { type: "boolean" },
            verifiedAt: { type: "string", nullable: true, format: "date-time" },
            sidhSchemeId: { type: "string", nullable: true },
            fundingType: { type: "string", nullable: true },
            beneficiaryType: { type: "string", nullable: true },
            validFrom: { type: "string", nullable: true, format: "date-time" },
            validTo: { type: "string", nullable: true, format: "date-time" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        SchemeListData: {
          type: "object",
          required: ["items", "total", "page", "pageSize"],
          properties: {
            items: { type: "array", items: ref("Scheme") },
            total: { type: "integer", minimum: 0 },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        CreateSchemeRequest: {
          type: "object",
          required: ["name", "code"],
          properties: {
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string" },
            status: { type: "string", enum: ["active", "inactive"] },
            syncEnabled: { type: "boolean" },
            sidhSchemeId: { type: "string" },
            fundingType: { type: "string" },
            beneficiaryType: { type: "string" },
            validFrom: { type: "string", format: "date" },
            validTo: { type: "string", format: "date" },
          },
        },
        UpdateSchemeRequest: {
          type: "object",
          properties: {
            name: { type: "string" },
            code: { type: "string" },
            description: { type: "string" },
            status: { type: "string", enum: ["active", "inactive"] },
            syncEnabled: { type: "boolean" },
            sidhSchemeId: { type: "string" },
            fundingType: { type: "string" },
            beneficiaryType: { type: "string" },
            validFrom: { type: "string", format: "date" },
            validTo: { type: "string", format: "date" },
          },
        },
        Course: {
          type: "object",
          required: ["id", "courseId", "sectorId", "programIds", "schemeIds", "courseName", "internalCourseCode", "sidhCourseId", "associatedQpOrJobRole", "nsqfLevel", "trainingHours", "gtUploadedDurationHours", "approvalStatus", "approvalDate", "validityStartDate", "validityEndDate", "minimumAge", "price", "qpCode", "jobRoleMappingType", "status", "version", "createdAt", "updatedAt"],
          properties: {
            id: { type: "string" },
            courseId: { type: "string" },
            sectorId: { type: "string" },
            programIds: { type: "array", items: { type: "string" } },
            schemeIds: { type: "array", items: { type: "string" } },
            courseName: { type: "string" },
            internalCourseCode: { type: "string" },
            sidhCourseId: { type: "string" },
            associatedQpOrJobRole: { type: "string" },
            nsqfLevel: { type: "number" },
            trainingHours: { type: "number" },
            gtUploadedDurationHours: { type: "number", nullable: true },
            approvalStatus: { type: "string", enum: ["approved", "pending", "rejected", "expired"] },
            approvalDate: { type: "string", nullable: true, format: "date-time" },
            validityStartDate: { type: "string", format: "date-time" },
            validityEndDate: { type: "string", format: "date-time" },
            minimumAge: { type: "number" },
            price: { type: "number" },
            assessmentMode: {
              type: "string",
              nullable: true,
              description: "The assessment mode chosen for the course on NSDC_SIDH. Batches are sent with it. Null follows the programme.",
            },
            qpCode: { type: "string" },
            jobRoleMappingType: { type: "string", enum: ["QP_NOS", "JOB_ROLE", "HYBRID"] },
            status: { type: "string", enum: ["active", "inactive"] },
            version: { type: "integer", minimum: 1 },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        CourseListData: {
          type: "object",
          required: ["items", "total", "page", "pageSize"],
          properties: {
            items: { type: "array", items: ref("Course") },
            total: { type: "integer", minimum: 0 },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        CreateCourseRequest: {
          type: "object",
          required: ["sectorId", "courseName", "internalCourseCode", "sidhCourseId", "associatedQpOrJobRole", "nsqfLevel", "trainingHours", "validityStartDate", "validityEndDate", "minimumAge", "price", "qpCode", "jobRoleMappingType"],
          properties: {
            sectorId: { type: "string" },
            programIds: { type: "array", items: { type: "string" } },
            schemeIds: { type: "array", items: { type: "string" } },
            courseName: { type: "string" },
            internalCourseCode: { type: "string" },
            sidhCourseId: { type: "string" },
            associatedQpOrJobRole: { type: "string" },
            nsqfLevel: { type: "number" },
            trainingHours: { type: "number" },
            gtUploadedDurationHours: { type: "number" },
            approvalStatus: { type: "string", enum: ["approved", "pending", "rejected", "expired"] },
            approvalDate: { type: "string", format: "date" },
            validityStartDate: { type: "string", format: "date" },
            validityEndDate: { type: "string", format: "date" },
            minimumAge: { type: "number" },
            price: { type: "number" },
            assessmentMode: {
              type: "string",
              nullable: true,
              description: "The assessment mode chosen for the course on NSDC_SIDH. Batches are sent with it. Null follows the programme.",
            },
            qpCode: { type: "string" },
            jobRoleMappingType: { type: "string", enum: ["QP_NOS", "JOB_ROLE", "HYBRID"] },
            status: { type: "string", enum: ["active", "inactive"] },
          },
        },
        UpdateCourseRequest: {
          type: "object",
          properties: {
            sectorId: { type: "string" },
            programIds: { type: "array", items: { type: "string" } },
            schemeIds: { type: "array", items: { type: "string" } },
            courseName: { type: "string" },
            internalCourseCode: { type: "string" },
            sidhCourseId: { type: "string" },
            associatedQpOrJobRole: { type: "string" },
            nsqfLevel: { type: "number" },
            trainingHours: { type: "number" },
            gtUploadedDurationHours: { type: "number" },
            approvalStatus: { type: "string", enum: ["approved", "pending", "rejected", "expired"] },
            approvalDate: { type: "string", format: "date" },
            validityStartDate: { type: "string", format: "date" },
            validityEndDate: { type: "string", format: "date" },
            minimumAge: { type: "number" },
            price: { type: "number" },
            assessmentMode: {
              type: "string",
              nullable: true,
              description: "The assessment mode chosen for the course on NSDC_SIDH. Batches are sent with it. Null follows the programme.",
            },
            qpCode: { type: "string" },
            jobRoleMappingType: { type: "string", enum: ["QP_NOS", "JOB_ROLE", "HYBRID"] },
            status: { type: "string", enum: ["active", "inactive"] },
            currentVersion: { type: "integer", minimum: 1 },
          },
        },
        CourseVersion: {
          type: "object",
          required: ["courseId", "version", "changedByUserId", "changeSummary", "createdAt", "snapshot"],
          properties: {
            courseId: { type: "string" },
            version: { type: "integer", minimum: 1 },
            changedByUserId: { type: "string", nullable: true },
            changeSummary: { type: "string", nullable: true },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            snapshot: { type: "object", additionalProperties: true },
          },
        },
        CandidateReferenceData: {
          type: "object",
          required: ["programs", "sectors", "schemes", "trainingCenters", "courses", "enums"],
          properties: {
            programs: { type: "array", items: ref("Program") },
            sectors: { type: "array", items: ref("Sector") },
            schemes: { type: "array", items: ref("Scheme") },
            trainingCenters: {
              type: "array",
              items: {
                type: "object",
                required: ["id", "centerId", "centerName", "centerCode"],
                properties: {
                  id: { type: "string" },
                  centerId: { type: "string" },
                  centerName: { type: "string" },
                  centerCode: { type: "string" },
                },
              },
            },
            courses: { type: "array", items: ref("Course") },
            enums: {
              type: "object",
              additionalProperties: {
                type: "array",
                items: {
                  type: "object",
                  required: ["code", "label"],
                  properties: {
                    code: { type: "string" },
                    label: { type: "string" },
                  },
                },
              },
            },
          },
        },
        CandidateRegistrationMode: {
          type: "string",
          enum: ["internal_registration", "existing_sidh_link"],
        },
        CandidateSyncStatus: {
          type: "string",
          enum: ["not_queued", "queued", "processing", "synced", "failed", "manual_review", "linked"],
        },
        CompletedCourseListMode: {
          type: "string",
          enum: ["exclude", "only", "include"],
          default: "exclude",
          description:
            "exclude hides learners with trainingStatus=completed from the default list. only returns those completed learners. include returns everyone.",
        },
        SyncJobStatus: {
          type: "string",
          enum: ["queued", "processing", "succeeded", "failed", "manual_review", "dead_letter"],
        },
        CandidateAddress: {
          type: "object",
          required: ["address", "state", "district", "pinCode", "city", "tehsil", "constituency"],
          properties: {
            address: { type: "string", nullable: true },
            state: { type: "string", nullable: true },
            district: { type: "string", nullable: true },
            pinCode: { type: "string", nullable: true },
            city: { type: "string", nullable: true },
            tehsil: { type: "string", nullable: true },
            constituency: { type: "string", nullable: true },
          },
        },
        CandidateCommunicationAddress: {
          allOf: [
            ref("CandidateAddress"),
            {
              type: "object",
              required: ["sameAsPermanent"],
              properties: {
                sameAsPermanent: { type: "boolean" },
              },
            },
          ],
        },
        CandidatePersonalDetails: {
          type: "object",
          required: ["fullName", "gender", "dateOfBirth", "disability"],
          properties: {
            salutation: { type: "string", nullable: true },
            fullName: { type: "string" },
            gender: { type: "string", nullable: true },
            dateOfBirth: { type: "string", format: "date", nullable: true },
            maritalStatus: { type: "string", nullable: true },
            fathersName: { type: "string", nullable: true },
            mothersName: { type: "string", nullable: true },
            guardiansName: { type: "string", nullable: true },
            religion: { type: "string", nullable: true },
            category: { type: "string", nullable: true },
            disability: { type: "boolean" },
            typeOfDisability: { type: "string", nullable: true },
            educationLevel: { type: "string", nullable: true },
          },
        },
        CandidateContactDetails: {
          type: "object",
          required: ["mobileNumber"],
          properties: {
            email: { type: "string", format: "email", nullable: true },
            countryCode: { type: "string", nullable: true },
            mobileNumber: { type: "string" },
          },
        },
        CandidateRegistrationPersonalDetails: {
          type: "object",
          required: ["namePrefix", "firstName", "gender", "dob"],
          properties: {
            namePrefix: { type: "string" },
            firstName: { type: "string" },
            gender: { type: "string" },
            dob: { type: "string", format: "date" },
            fatherName: { type: "string", nullable: true },
            guardianName: { type: "string", nullable: true },
          },
        },
        CandidateRegistrationContactDetails: {
          type: "object",
          required: ["phone"],
          properties: {
            email: { type: "string", format: "email", nullable: true },
            phone: { type: "string" },
            countryCode: { type: "string", nullable: true },
          },
        },
        CandidateRegistrationLocationDetails: {
          type: "object",
          description: "Local-only fields captured from the candidate_details.xlsx template. These are stored internally and are not sent to the SIDH candidate registration endpoint.",
          properties: {
            state: { type: "string", nullable: true, example: "ODISHA" },
            district: { type: "string", nullable: true, example: "CUTTACK" },
            centerName: { type: "string", nullable: true, example: "Center One" },
          },
        },
        CandidateIdentity: {
          type: "object",
          required: ["idType"],
          properties: {
            idType: { type: "string" },
            typeOfAlternateId: { type: "string", nullable: true },
            aadhaarReferenceNo: { type: "string", nullable: true },
            idNumber: { type: "string", nullable: true },
          },
        },
        CandidateDomicile: {
          type: "object",
          required: ["state", "district"],
          properties: {
            state: { type: "string", nullable: true },
            district: { type: "string", nullable: true },
          },
        },
        CandidateExperience: {
          type: "object",
          required: ["trainingStatus"],
          properties: {
            trainingStatus: { type: "string", nullable: true },
            previousExperienceSector: { type: "string", nullable: true },
            monthsOfPreviousExperience: { type: "integer", nullable: true },
            employed: { type: "string", nullable: true },
            employmentStatus: { type: "string", nullable: true },
            employmentDetails: { type: "string", nullable: true },
            heardAboutUs: { type: "string", nullable: true },
          },
        },
        CandidateSyncState: {
          type: "object",
          nullable: true,
          properties: {
            status: ref("CandidateSyncStatus"),
            lastJobId: { type: "string", nullable: true },
            lastAttemptAt: { type: "string", nullable: true, format: "date-time" },
            lastSuccessAt: { type: "string", nullable: true, format: "date-time" },
            lastFailureCode: { type: "string", nullable: true },
            lastFailureMessage: { type: "string", nullable: true },
            retryCount: { type: "integer", minimum: 0 },
          },
        },
        Candidate: {
          type: "object",
          required: [
            "id",
            "candidateId",
            "programId",
            "centerId",
            "registrationMode",
            "personalDetails",
            "contactDetails",
            "locationDetails",
            "domicile",
            "identity",
            "permanentAddress",
            "communicationAddress",
            "experience",
            "sidhCandidateId",
            "syncState",
            "createdAt",
            "updatedAt"
          ],
          properties: {
            id: { type: "string" },
            candidateId: { type: "string" },
            program: {
              type: "string",
              nullable: true,
              description: "Learner program name: a default such as Farmer or CSR, or one added through /masters/learner-programs.",
            },
            programId: { type: "string" },
            centerId: { type: "string" },
            registrationMode: ref("CandidateRegistrationMode"),
            personalDetails: ref("CandidatePersonalDetails"),
            contactDetails: ref("CandidateContactDetails"),
            locationDetails: ref("CandidateRegistrationLocationDetails"),
            domicile: ref("CandidateDomicile"),
            identity: ref("CandidateIdentity"),
            permanentAddress: ref("CandidateAddress"),
            communicationAddress: ref("CandidateCommunicationAddress"),
            experience: ref("CandidateExperience"),
            sidhCandidateId: { type: "string", nullable: true },
            syncState: ref("CandidateSyncState"),
            duplicateHash: { type: "string" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        CreateCandidateRequest: {
          type: "object",
          required: [
            "program",
            "personalDetails",
            "contactDetails"
          ],
          properties: {
            program: {
              type: "string",
              description: "Learner program name: a default such as Farmer or CSR, or one added through /masters/learner-programs.",
            },
            personalDetails: ref("CandidateRegistrationPersonalDetails"),
            contactDetails: ref("CandidateRegistrationContactDetails"),
            locationDetails: ref("CandidateRegistrationLocationDetails"),
          },
        },
        UpdateCandidateRequest: {
          type: "object",
          properties: {
            programId: { type: "string" },
            centerId: { type: "string" },
            registrationMode: ref("CandidateRegistrationMode"),
            personalDetails: ref("CandidatePersonalDetails"),
            contactDetails: ref("CandidateContactDetails"),
            locationDetails: ref("CandidateRegistrationLocationDetails"),
            identity: ref("CandidateIdentity"),
            domicile: ref("CandidateDomicile"),
            permanentAddress: ref("CandidateAddress"),
            communicationAddress: ref("CandidateCommunicationAddress"),
            experience: ref("CandidateExperience"),
          },
        },
        CandidateListData: {
          type: "object",
          required: ["items", "page", "pageSize", "total"],
          properties: {
            items: { type: "array", items: ref("Candidate") },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1 },
            total: { type: "integer", minimum: 0 },
          },
        },
        LearnerProgram: {
          type: "object",
          required: ["learnerProgramId", "name", "learnerCount"],
          properties: {
            learnerProgramId: { type: "string", nullable: true, description: "Null for default programs." },
            name: { type: "string" },
            learnerCount: { type: "integer", minimum: 0 },
          },
        },
        LinkExistingSidhCandidateRequest: {
          type: "object",
          required: ["programId", "centerId", "sidhCandidateId", "mobileNumber", "fullName", "dateOfBirth"],
          properties: {
            programId: {
              type: "string",
              description: "Learner program such as Farmer or Farmer - Upskilling. A Master Data program ID is also accepted.",
            },
            centerId: { type: "string" },
            sidhCandidateId: { type: "string" },
            mobileNumber: { type: "string" },
            fullName: { type: "string" },
            dateOfBirth: { type: "string", format: "date" },
          },
        },
        CandidateImportRequest: {
          type: "object",
          required: ["file"],
          description: "Upload the Skill India candidate workbook. The current UI downloads a generated candidate_details.xlsx template; the accepted headers are Name Prefix, Full Name, Gender, DOB, Father's Name, Guardian's Name, Email, Phone, Country Code, State, District, Program, Center Name, Sector (reference only), and Course (reference only). Full Name maps to personalDetails.firstName (legacy First Name headers are still accepted). Name Prefix must be Mr, Mrs, Ms, or Mx. Gender must be Male, Female, or Transgender. Program must be one of the learner programs (see /masters/learner-programs). Sector and Course are reference-only fields; after choosing a sector, the course dropdown lists only courses for that sector.",
          properties: {
            file: { type: "string", format: "binary" },
            programId: { type: "string", description: "Optional internal program scope. Defaults to candidate_registration when omitted." },
            centerId: { type: "string", description: "Optional internal center scope. Defaults from the actor scope or a technical candidate-registration center ID when omitted." },
            registrationMode: ref("CandidateRegistrationMode"),
          },
        },
        BulkQueueCandidateSyncRequest: {
          type: "object",
          required: ["candidateIds"],
          properties: {
            candidateIds: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: { type: "string" },
            },
          },
        },
        CandidateImportJob: {
          type: "object",
          required: [
            "id",
            "importJobId",
            "fileName",
            "status",
            "programId",
            "centerId",
            "registrationMode",
            "totalRows",
            "validRows",
            "invalidRows",
            "duplicateRows",
            "committedRows",
            "skippedRows",
            "committedAt",
            "createdAt",
            "updatedAt"
          ],
          properties: {
            id: { type: "string" },
            importJobId: { type: "string" },
            fileName: { type: "string" },
            status: { type: "string", enum: ["staged", "committed", "failed"] },
            programId: { type: "string" },
            centerId: { type: "string" },
            registrationMode: ref("CandidateRegistrationMode"),
            totalRows: { type: "integer", minimum: 0 },
            validRows: { type: "integer", minimum: 0 },
            invalidRows: { type: "integer", minimum: 0 },
            duplicateRows: { type: "integer", minimum: 0 },
            committedRows: { type: "integer", minimum: 0 },
            skippedRows: { type: "integer", minimum: 0, description: "Rows that were ready but could not be saved; each has its reason" },
            committedAt: { type: "string", nullable: true, format: "date-time" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        CandidateImportRow: {
          type: "object",
          required: ["rowId", "rowNumber", "status", "errors", "duplicateOfCandidateId", "candidateId", "normalized"],
          properties: {
            rowId: { type: "string" },
            rowNumber: { type: "integer", minimum: 1 },
            status: { type: "string", enum: ["valid", "invalid", "duplicate", "committed", "skipped"] },
            errors: { type: "array", items: ref("ApiErrorDetail") },
            duplicateOfCandidateId: { type: "string", nullable: true },
            candidateId: { type: "string", nullable: true },
            normalized: { type: "object", additionalProperties: true },
          },
        },
        CandidateImportRowListData: {
          type: "object",
          required: ["items", "page", "pageSize", "total"],
          properties: {
            items: { type: "array", items: ref("CandidateImportRow") },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1 },
            total: { type: "integer", minimum: 0 },
          },
        },
        CourseImportJob: {
          type: "object",
          required: [
            "id",
            "importJobId",
            "fileName",
            "status",
            "totalRows",
            "validRows",
            "invalidRows",
            "duplicateRows",
            "committedRows",
            "committedAt",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string" },
            importJobId: { type: "string" },
            fileName: { type: "string" },
            status: { type: "string", enum: ["staged", "committed", "failed"] },
            totalRows: { type: "integer", minimum: 0 },
            validRows: { type: "integer", minimum: 0 },
            invalidRows: { type: "integer", minimum: 0 },
            duplicateRows: { type: "integer", minimum: 0 },
            updateRows: { type: "integer", minimum: 0, description: "Rows matching an existing course whose SIDH validity dates will be updated on commit." },
            committedRows: { type: "integer", minimum: 0 },
            committedAt: { type: "string", nullable: true, format: "date-time" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        CourseImportRow: {
          type: "object",
          required: ["rowId", "rowNumber", "status", "errors", "duplicateOfCourseId", "courseId", "normalized"],
          properties: {
            rowId: { type: "string" },
            rowNumber: { type: "integer", minimum: 1 },
            status: { type: "string", enum: ["valid", "invalid", "duplicate", "update", "committed", "updated", "skipped"] },
            errors: { type: "array", items: ref("ApiErrorDetail") },
            duplicateOfCourseId: { type: "string", nullable: true },
            courseId: { type: "string", nullable: true },
            normalized: { type: "object", additionalProperties: true },
          },
        },
        CourseImportRowListData: {
          type: "object",
          required: ["items", "page", "pageSize", "total"],
          properties: {
            items: { type: "array", items: ref("CourseImportRow") },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1 },
            total: { type: "integer", minimum: 0 },
          },
        },
        SyncJob: {
          type: "object",
          required: ["id", "syncJobId", "entityType", "entityId", "candidateId", "status", "retryCount", "latestRemoteCandidateId", "payloadSnapshot", "attempts", "nextRunAt", "createdAt", "updatedAt"],
          properties: {
            id: { type: "string" },
            syncJobId: { type: "string" },
            entityType: { type: "string", enum: ["candidate"] },
            entityId: { type: "string" },
            candidateId: { type: "string" },
            status: ref("SyncJobStatus"),
            retryCount: { type: "integer", minimum: 0 },
            latestRemoteCandidateId: { type: "string", nullable: true },
            payloadSnapshot: { type: "object", additionalProperties: true },
            attempts: { type: "array", items: { type: "object", additionalProperties: true } },
            nextRunAt: { type: "string", nullable: true, format: "date-time" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        SyncJobTransaction: {
          type: "object",
          required: ["transactionId", "operation", "endpoint", "responseStatus", "success", "createdAt"],
          properties: {
            transactionId: { type: "string" },
            operation: { type: "string" },
            endpoint: { type: "string" },
            responseStatus: { type: "integer", nullable: true },
            success: { type: "boolean" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        SyncJobDetail: {
          allOf: [
            ref("SyncJob"),
            {
              type: "object",
              required: ["transactions"],
              properties: {
                transactions: { type: "array", items: ref("SyncJobTransaction") },
              },
            },
          ],
        },
        ProcessedSyncJob: {
          type: "object",
          required: ["syncJobId", "candidateId", "status", "message", "remoteCandidateId"],
          properties: {
            syncJobId: { type: "string" },
            candidateId: { type: "string" },
            status: { type: "string", enum: ["queued", "succeeded", "manual_review", "dead_letter"] },
            message: { type: "string" },
            remoteCandidateId: { type: "string", nullable: true },
          },
        },
        ProcessSyncJobsRequest: {
          type: "object",
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 5000, default: 25 },
          },
        },
        ProcessSyncJobsResult: {
          type: "object",
          required: ["processedCount", "succeededCount", "retryScheduledCount", "manualReviewCount", "deadLetterCount", "jobs"],
          properties: {
            processedCount: { type: "integer", minimum: 0 },
            succeededCount: { type: "integer", minimum: 0 },
            retryScheduledCount: { type: "integer", minimum: 0 },
            manualReviewCount: { type: "integer", minimum: 0 },
            deadLetterCount: { type: "integer", minimum: 0 },
            jobs: { type: "array", items: ref("ProcessedSyncJob") },
          },
        },
        SyncHealthData: {
          type: "object",
          required: [
            "circuitOpen",
            "concurrency",
            "driver",
            "errorRateLastMinute",
            "inFlight",
            "queueDepth",
            "rateLimitPerSec",
            "terminal",
            "throughputPerMinute",
          ],
          properties: {
            circuitOpen: { type: "boolean" },
            concurrency: { type: "integer" },
            driver: { type: "string", enum: ["redis", "mongo"] },
            errorRateLastMinute: { type: "number" },
            inFlight: {
              type: "object",
              required: ["batch", "candidate", "enrollment", "total"],
              properties: {
                batch: { type: "integer" },
                candidate: { type: "integer" },
                enrollment: { type: "integer" },
                total: { type: "integer" },
              },
            },
            queueDepth: {
              type: "object",
              required: ["batch", "candidate", "enrollment", "total"],
              properties: {
                batch: { type: "integer" },
                candidate: { type: "integer" },
                enrollment: { type: "integer" },
                total: { type: "integer" },
              },
            },
            rateLimitPerSec: { type: "integer" },
            terminal: {
              type: "object",
              required: ["deadLetter", "manualReview"],
              properties: {
                deadLetter: { type: "integer" },
                manualReview: { type: "integer" },
              },
            },
            throughputPerMinute: {
              type: "object",
              required: ["failed", "succeeded"],
              properties: {
                failed: { type: "integer" },
                succeeded: { type: "integer" },
              },
            },
          },
        },
        ReplaySyncJobsRequest: {
          type: "object",
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 5000, default: 100 },
            syncJobIds: { type: "array", items: { type: "string" }, maxItems: 5000 },
          },
        },
        ReplaySyncJobsResult: {
          type: "object",
          required: ["replayedCount", "syncJobIds"],
          properties: {
            replayedCount: { type: "integer", minimum: 0 },
            syncJobIds: { type: "array", items: { type: "string" } },
          },
        },
        BatchCandidate: {
          type: "object",
          required: ["batchCandidateId", "candidateId", "candidateName", "candidateMobileNumber", "enrollmentStatus", "sidhCandidateId", "trainingStatus"],
          properties: {
            batchCandidateId: { type: "string" },
            candidateId: { type: "string" },
            candidateName: { type: "string", nullable: true },
            candidateMobileNumber: { type: "string", nullable: true },
            enrollmentStatus: { type: "string", enum: ["not_enrolled", "queued", "processing", "synced", "failed", "manual_review", "cancelled"] },
            sidhCandidateId: { type: "string", nullable: true },
            trainingStatus: { type: "string", nullable: true },
          },
        },
        BatchSyncStateView: {
          type: "object",
          required: ["status", "retryCount", "lastJobId", "lastFailureCode", "lastFailureMessage", "lastSuccessAt", "lastAttemptAt", "mayBeOnSidh", "nextRunAt", "remoteStatus", "requestFingerprint", "attempts"],
          properties: {
            mayBeOnSidh: { type: "boolean", description: "SIDH gave no clear answer to an earlier try, so it may already have this. The batch or its learner list must not be changed until that is settled." },
            nextRunAt: { type: "string", nullable: true, format: "date-time", description: "When the server sends or tries it next. Null when nothing is waiting." },
            status: { type: "string", enum: ["not_synced", "queued", "processing", "synced", "failed", "manual_review", "cancelled"] },
            retryCount: { type: "integer", minimum: 0 },
            lastJobId: { type: "string", nullable: true },
            lastFailureCode: { type: "string", nullable: true },
            lastFailureMessage: { type: "string", nullable: true },
            lastSuccessAt: { type: "string", nullable: true, format: "date-time" },
            lastAttemptAt: { type: "string", nullable: true, format: "date-time" },
            remoteStatus: { type: "string", nullable: true },
            requestFingerprint: { type: "string", nullable: true },
            attempts: { type: "array", items: { type: "object", additionalProperties: true } },
          },
        },
        Batch: {
          type: "object",
          required: ["id", "batchId", "batchCode", "batchName", "batchSize", "courseId", "schemeId", "centerId", "startDate", "endDate", "assessmentDate", "startTime", "endTime", "trainingHoursPerDay", "fee", "status", "syncEnabled", "allowAssessmentBeforeBatchEnd", "allowCandidateOverlap", "assessmentEligibilityThreshold", "candidateCount", "sidhBatchId", "syncState"],
          properties: {
            id: { type: "string" },
            batchId: { type: "string" },
            batchCode: { type: "string" },
            batchName: { type: "string", nullable: true },
            batchSize: { type: "integer", minimum: 1, maximum: MAX_BATCH_SIZE },
            courseId: { type: "string" },
            courseName: { type: "string", nullable: true, description: "Linked course name, resolved even after the course validity has expired." },
            sidhCourseId: { type: "string", nullable: true },
            courseValidityEndDate: { type: "string", nullable: true, format: "date" },
            schemeId: { type: "string" },
            centerId: { type: "string" },
            startDate: { type: "string", nullable: true, format: "date" },
            endDate: { type: "string", nullable: true, format: "date" },
            assessmentDate: { type: "string", nullable: true, format: "date" },
            startTime: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
            endTime: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
            trainingHoursPerDay: { type: "integer", minimum: 1, maximum: 24 },
            fee: { type: "number", minimum: 0, description: "0 when learners pay nothing." },
            status: { type: "string", enum: ["draft", "ready", "active", "completed", "cancelled"] },
            syncEnabled: { type: "boolean" },
            allowAssessmentBeforeBatchEnd: { type: "boolean" },
            allowCandidateOverlap: {
              type: "boolean",
              deprecated: true,
              description: "Retained for API compatibility. Concurrent batch enrollment is always blocked until the learner's current batch ends.",
            },
            assessmentEligibilityThreshold: { type: "integer", minimum: 0, maximum: 100 },
            candidateCount: { type: "integer", minimum: 0, maximum: MAX_BATCH_SIZE },
            enrollmentCounts: {
              type: "object",
              description: "Learners per SIDH enrollment status in this batch; cancelled enrollments are left out.",
              properties: Object.fromEntries(
                ["synced", "queued", "processing", "failed", "manual_review", "not_enrolled"].map((status) => [status, { type: "integer", minimum: 0 }]),
              ),
            },
            sidhBatchId: { type: "string", nullable: true },
            syncState: {
              type: "object",
              required: ["batchSync", "enrollmentSync"],
              properties: {
                batchSync: ref("BatchSyncStateView"),
                enrollmentSync: ref("BatchSyncStateView"),
              },
            },
            candidates: { type: "array", items: ref("BatchCandidate") },
          },
        },
        BatchListData: {
          type: "object",
          required: ["items", "page", "pageSize", "total"],
          properties: {
            items: { type: "array", items: ref("Batch") },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1 },
            total: { type: "integer", minimum: 0 },
          },
        },
        CreateBatchRequest: {
          type: "object",
          required: ["batchCode", "courseId", "schemeId", "centerId", "startDate", "endDate", "assessmentDate"],
          properties: {
            batchCode: { type: "string" },
            batchName: { type: "string" },
            batchSize: { type: "integer", minimum: 1, maximum: MAX_BATCH_SIZE, default: DEFAULT_BATCH_SIZE },
            courseId: { type: "string" },
            schemeId: { type: "string" },
            centerId: { type: "string" },
            startDate: { type: "string", format: "date" },
            endDate: { type: "string", format: "date" },
            assessmentDate: { type: "string", format: "date" },
            startTime: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", default: "09:00" },
            endTime: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", default: "17:00" },
            trainingHoursPerDay: { type: "integer", minimum: 1, maximum: 24, default: 8 },
            fee: { type: "number", minimum: 0, description: "0 when learners pay nothing." },
            assessmentEligibilityThreshold: { type: "integer", minimum: 0, maximum: 100, default: 70 },
            candidateIds: { type: "array", items: { type: "string" }, maxItems: MAX_BATCH_SIZE },
            syncEnabled: { type: "boolean", default: true },
            status: { type: "string", enum: ["draft", "ready", "active", "completed", "cancelled"] },
          },
        },
        UpdateBatchRequest: {
          type: "object",
          properties: {
            batchCode: { type: "string" },
            batchName: { type: "string" },
            batchSize: { type: "integer", minimum: 1, maximum: MAX_BATCH_SIZE },
            courseId: { type: "string" },
            schemeId: { type: "string" },
            centerId: { type: "string" },
            startDate: { type: "string", format: "date" },
            endDate: { type: "string", format: "date" },
            assessmentDate: { type: "string", format: "date" },
            startTime: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
            endTime: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
            trainingHoursPerDay: { type: "integer", minimum: 1, maximum: 24 },
            fee: { type: "number", minimum: 0, description: "0 when learners pay nothing." },
            assessmentEligibilityThreshold: { type: "integer", minimum: 0, maximum: 100 },
            syncEnabled: { type: "boolean" },
            status: { type: "string", enum: ["draft", "ready", "active", "completed", "cancelled"] },
          },
        },
        AddCandidatesToBatchRequest: {
          type: "object",
          required: ["candidateIds"],
          properties: {
            candidateIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_BATCH_SIZE },
          },
        },
        BatchSyncRequest: {
          type: "object",
          properties: {
            confirmedNotOnSidh: {
              type: "boolean",
              default: false,
              description: "Needed when SIDH gave no clear answer to an earlier push: someone looked at the NSDC_SIDH portal and the batch is not there.",
            },
            forceResync: { type: "boolean", default: false },
          },
        },
        EnrollmentSyncRequest: {
          type: "object",
          properties: {
            candidateIds: { type: "array", items: { type: "string" } },
            forceResync: { type: "boolean", default: false },
          },
        },
        CreateBatchEnrollmentJobRequest: {
          type: "object",
          required: ["candidateIds"],
          properties: {
            candidateIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_BATCH_SIZE },
          },
        },
        MultiBatchEnrollmentCommitRequest: {
          type: "object",
          required: ["jobs"],
          properties: {
            jobs: {
              type: "array",
              minItems: 1,
              maxItems: 200,
              items: {
                type: "object",
                required: ["batchId", "enrollmentJobId"],
                properties: {
                  batchId: { type: "string" },
                  enrollmentJobId: { type: "string" },
                },
              },
            },
          },
        },
        MultiBatchEnrollmentAllocation: {
          type: "object",
          required: ["batchId", "batchCode", "batchName", "job", "selectedRows"],
          properties: {
            batchId: { type: "string" },
            batchCode: { type: "string" },
            batchName: { type: "string", nullable: true },
            job: { oneOf: [ref("BatchEnrollmentJob"), { type: "null" }] },
            selectedRows: { type: "integer", minimum: 0 },
          },
        },
        MultiBatchEnrollmentImportResult: {
          type: "object",
          required: ["allocations", "leftoverCandidateIds", "leftoverCount", "leftovers", "purpose"],
          properties: {
            allocations: { type: "array", items: ref("MultiBatchEnrollmentAllocation") },
            leftoverCandidateIds: { type: "array", items: { type: "string" } },
            leftoverCount: { type: "integer", minimum: 0 },
            leftovers: {
              type: "array",
              description: "Learners who got no seat, each with the reason",
              items: {
                type: "object",
                required: ["candidateId", "candidateName", "reason", "rowNumber"],
                properties: {
                  candidateId: { type: "string" },
                  candidateName: { type: "string", nullable: true },
                  reason: { type: "string" },
                  rowNumber: { type: "integer", minimum: 1 },
                },
              },
            },
            purpose: { type: "string", enum: ["multi-batch"] },
          },
        },
        MultiBatchEnrollmentCommitResult: {
          type: "object",
          required: ["jobs", "failed"],
          properties: {
            jobs: { type: "array", items: ref("BatchEnrollmentJob") },
            failed: {
              type: "array",
              items: {
                type: "object",
                required: ["batchId", "enrollmentJobId", "message"],
                properties: {
                  batchId: { type: "string" },
                  enrollmentJobId: { type: "string" },
                  message: { type: "string" },
                },
              },
            },
          },
        },
        BatchEnrollmentJob: {
          type: "object",
          required: [
            "id",
            "enrollmentJobId",
            "batchId",
            "status",
            "totalRows",
            "validRows",
            "invalidRows",
            "duplicateRows",
            "committedRows",
            "committedAt",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string" },
            enrollmentJobId: { type: "string" },
            batchId: { type: "string" },
            status: { type: "string", enum: ["staged", "committed", "failed"] },
            totalRows: { type: "integer", minimum: 0 },
            validRows: { type: "integer", minimum: 0 },
            invalidRows: { type: "integer", minimum: 0 },
            duplicateRows: { type: "integer", minimum: 0 },
            committedRows: { type: "integer", minimum: 0 },
            committedAt: { type: "string", nullable: true, format: "date-time" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
          },
        },
        BatchEnrollmentRow: {
          type: "object",
          required: ["rowId", "rowNumber", "candidateId", "candidateName", "candidateMobileNumber", "status", "errors"],
          properties: {
            rowId: { type: "string" },
            rowNumber: { type: "integer", minimum: 1 },
            candidateId: { type: "string" },
            candidateName: { type: "string", nullable: true },
            candidateMobileNumber: { type: "string", nullable: true },
            status: { type: "string", enum: ["valid", "invalid", "duplicate", "committed", "skipped"] },
            errors: { type: "array", items: ref("ApiErrorDetail") },
          },
        },
        BatchEnrollmentRowListData: {
          type: "object",
          required: ["items", "page", "pageSize", "total"],
          properties: {
            items: { type: "array", items: ref("BatchEnrollmentRow") },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1 },
            total: { type: "integer", minimum: 0 },
          },
        },
        TrainingAssessmentTrainingDetails: {
          type: "object",
          required: ["trainingStatus", "attendance"],
          properties: {
            trainingStatus: { type: "string", enum: ["completed", "dropout"] },
            attendance: { type: "integer", minimum: 0, maximum: 100 },
          },
        },
        TrainingAssessmentAssessmentDetails: {
          type: "object",
          required: ["assessmentStatus", "assessmentPercentage", "assessmentDataUploadedOn", "assessmentAgency", "assessorID", "assessorName"],
          properties: {
            assessmentStatus: { type: "string", enum: ["Pass", "Fail"] },
            assessmentPercentage: { type: "integer", minimum: 0, maximum: 100 },
            grade: { type: "string" },
            assessmentDataUploadedOn: { type: "string", example: "2026-02-05" },
            assessmentAgency: { type: "string", default: "Self" },
            assessorID: { type: "string" },
            assessorName: { type: "string" },
          },
        },
        TrainingAssessmentCertificationDetails: {
          type: "object",
          required: ["certificationName", "isCertified", "certifyingAgency", "certificationDate"],
          properties: {
            certificationName: { type: "string" },
            isCertified: { type: "boolean" },
            certifyingAgency: { type: "string" },
            certificationDate: { type: "string", example: "2026-02-05" },
          },
        },
        TrainingAssessmentCandidate: {
          type: "object",
          required: ["candidateID", "trainingDetails", "assessmentDetails", "certificationDetails"],
          properties: {
            candidateID: { type: "string" },
            trainingDetails: ref("TrainingAssessmentTrainingDetails"),
            assessmentDetails: ref("TrainingAssessmentAssessmentDetails"),
            certificationDetails: ref("TrainingAssessmentCertificationDetails"),
          },
        },
        TrainingAssessmentSubmissionRequest: {
          type: "object",
          required: ["candidates"],
          properties: {
            batchId: {
              oneOf: [{ type: "string" }, { type: "integer" }],
              description: "Optional check only. The server uses the SIDH ID of the batch in the path and refuses a different one.",
            },
            candidates: {
              type: "array",
              minItems: 1,
              items: ref("TrainingAssessmentCandidate"),
              description: "Every learner enrolled on SIDH, each exactly once. SIDH takes one assessment per batch.",
            },
          },
        },
        AssessmentSubmissionResult: {
          type: "object",
          required: ["learnerCount", "message", "submittedAt"],
          properties: {
            learnerCount: { type: "integer", minimum: 1 },
            message: { type: "string", description: "What SIDH answered" },
            submittedAt: { type: "string", format: "date-time" },
          },
        },
        AssessmentSubmission: {
          type: "object",
          required: ["status", "message", "requestedAt", "finishedAt", "learners"],
          properties: {
            status: { type: "string", enum: ["sending", "accepted", "refused", "unconfirmed"] },
            message: { type: "string", nullable: true },
            requestedAt: { type: "string", format: "date-time" },
            finishedAt: { type: "string", nullable: true, format: "date-time" },
            learners: { type: "array", items: { type: "object", additionalProperties: true } },
          },
        },
        CertificateGenerationRequest: {
          type: "object",
          oneOf: [{ required: ["candidateId"] }, { required: ["userName"] }],
          properties: {
            candidateId: { type: "string", description: "SIDH candidate ID. Sent as userName to SIDH when userName is omitted." },
            userName: { type: "string", description: "SIDH userName/candidate ID expected by the certificate API." },
          },
        },
        SidhOperationResult: {
          type: "object",
          required: ["responseBody", "responseStatus"],
          properties: {
            responseBody: { nullable: true, additionalProperties: true },
            responseStatus: { type: "integer" },
          },
        },
        BatchStatus: {
          type: "object",
          required: ["batchId", "batchCode", "candidateCount", "sidhBatchId", "batchSync", "enrollmentSync", "enrollmentCounts"],
          properties: {
            batchId: { type: "string" },
            batchCode: { type: "string" },
            candidateCount: { type: "integer", minimum: 0, maximum: MAX_BATCH_SIZE },
            sidhBatchId: { type: "string", nullable: true },
            batchSync: ref("BatchSyncStateView"),
            enrollmentSync: ref("BatchSyncStateView"),
            enrollmentCounts: { type: "object", additionalProperties: { type: "integer", minimum: 0 } },
          },
        },
        AttendanceImportRequest: {
          type: "object",
          required: ["batchId", "file"],
          properties: {
            batchId: { type: "string" },
            file: { type: "string", format: "binary" },
          },
        },
        AttendanceImportRow: {
          type: "object",
          required: ["rowId", "rowNumber", "candidateId", "attendanceDate", "attendanceStatus", "trainingStatus", "status", "errors", "normalized"],
          properties: {
            rowId: { type: "string" },
            rowNumber: { type: "integer", minimum: 1 },
            candidateId: { type: "string", nullable: true },
            attendanceDate: { type: "string", nullable: true, format: "date" },
            attendanceStatus: { type: "string", nullable: true, enum: ["present", "absent"] },
            trainingStatus: { type: "string", nullable: true, enum: ["ongoing", "completed", "dropout"] },
            status: { type: "string", enum: ["valid", "invalid", "duplicate"] },
            errors: { type: "array", items: ref("ApiErrorDetail") },
            normalized: { type: "object", additionalProperties: true },
          },
        },
        AttendanceImportJob: {
          type: "object",
          required: ["id", "attendanceUploadId", "batchId", "fileName", "status", "totalRows", "validRows", "invalidRows", "committedRows", "committedAt", "createdAt", "updatedAt", "rows"],
          properties: {
            id: { type: "string" },
            attendanceUploadId: { type: "string" },
            batchId: { type: "string" },
            fileName: { type: "string" },
            status: { type: "string", enum: ["staged", "validated", "committed", "failed"] },
            totalRows: { type: "integer", minimum: 0 },
            validRows: { type: "integer", minimum: 0 },
            invalidRows: { type: "integer", minimum: 0 },
            committedRows: { type: "integer", minimum: 0 },
            committedAt: { type: "string", nullable: true, format: "date-time" },
            createdAt: { type: "string", nullable: true, format: "date-time" },
            updatedAt: { type: "string", nullable: true, format: "date-time" },
            rows: { type: "array", items: ref("AttendanceImportRow") },
          },
        },
        AttendanceCommitRequest: {
          type: "object",
          properties: {
            overwriteExisting: { type: "boolean", default: false },
          },
        },
        AttendanceDaySummary: {
          type: "object",
          required: ["attendanceDate", "presentCount", "absentCount", "expectedCandidateCount"],
          properties: {
            attendanceDate: { type: "string", nullable: true, format: "date" },
            presentCount: { type: "integer", minimum: 0 },
            absentCount: { type: "integer", minimum: 0 },
            expectedCandidateCount: { type: "integer", minimum: 0 },
          },
        },
        AttendanceCandidateSummary: {
          type: "object",
          required: ["candidateId", "candidateName", "attendancePercentage", "presentDays", "totalSessions", "trainingStatus", "eligibleForAssessment", "enrollmentStatus"],
          properties: {
            candidateId: { type: "string" },
            candidateName: { type: "string", nullable: true },
            attendancePercentage: { type: "number", format: "double" },
            presentDays: { type: "integer", minimum: 0 },
            totalSessions: { type: "integer", minimum: 0 },
            trainingStatus: { type: "string", nullable: true },
            eligibleForAssessment: { type: "boolean" },
            enrollmentStatus: { type: "string" },
          },
        },
        AttendanceSummary: {
          type: "object",
          required: ["batchId", "assessmentEligibilityThreshold", "totalSessions", "dailySessions", "candidates", "assessment", "sidhStage"],
          properties: {
            assessment: { allOf: [ref("AssessmentSubmission")], nullable: true, description: "The assessment SIDH accepted, or else the latest one sent" },
            sidhStage: { type: "string", nullable: true, enum: ["active", "assessed", "certified", "cancelled"] },
            batchId: { type: "string" },
            assessmentEligibilityThreshold: { type: "integer", minimum: 0, maximum: 100 },
            totalSessions: { type: "integer", minimum: 0 },
            dailySessions: { type: "array", items: ref("AttendanceDaySummary") },
            candidates: { type: "array", items: ref("AttendanceCandidateSummary") },
          },
        },
        SyncJobListData: {
          type: "object",
          required: ["items", "page", "pageSize", "total"],
          properties: {
            items: { type: "array", items: ref("SyncJob") },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1 },
            statusCounts: {
              type: "object",
              description: "Jobs per status across every page, ignoring the status filter.",
              additionalProperties: { type: "integer", minimum: 0 },
            },
            total: { type: "integer", minimum: 0 },
          },
        },
        HealthData: {
          type: "object",
          required: ["status", "appEnv", "nodeEnv", "sidhEnv", "sidhBaseUrl", "timestamp"],
          properties: {
            status: { type: "string", example: "ok" },
            appEnv: { type: "string" },
            nodeEnv: { type: "string" },
            sidhEnv: { type: "string", enum: ["uat", "production"] },
            sidhBaseUrl: { type: "string", format: "uri" },
            timestamp: { type: "string", format: "date-time" },
          },
        },
        ReadinessData: {
          type: "object",
          required: ["status", "databaseState"],
          properties: {
            status: { type: "string", example: "ready" },
            databaseState: { type: "integer", example: 1 },
          },
        },
        OpenApiDocument: {
          type: "object",
          description: "Self-describing OpenAPI document returned by this endpoint",
          additionalProperties: true,
        },
      },
    },
    paths: {
      "/auth/login": {
        post: {
          tags: ["Auth"],
          summary: "Authenticate a portal user and issue a session cookie",
          description:
            "Training partner logins complete immediately. Any account with an admin role gets an OTP challenge, whatever `portal` is sent or if it is left out, and needs `/auth/login/verify-otp` before a session cookie is issued.",
          requestBody: {
            required: true,
            content: jsonContent(ref("LoginRequest")),
          },
          responses: {
            200: {
              description: "Login successful or admin OTP challenge issued",
              content: {
                "application/json": {
                  schema: {
                    oneOf: [
                      successSchema(ref("LoginResponseData")),
                      successSchema(ref("LoginOtpChallengeData")),
                    ],
                  },
                },
              },
            },
            400: errorResponse("Validation failed"),
            401: errorResponse("Invalid credentials"),
            403: errorResponse("Portal access denied or user inactive"),
            500: errorResponse("Unexpected server error"),
          },
        },
      },
      "/auth/login/verify-otp": {
        post: {
          tags: ["Auth"],
          summary: "Complete admin login with a verification code",
          requestBody: {
            required: true,
            content: jsonContent(ref("LoginVerifyOtpRequest")),
          },
          responses: {
            200: successResponse("Login successful", ref("LoginResponseData")),
            400: errorResponse("Validation failed, wrong code, expired code, or replaced challenge"),
            403: errorResponse("Portal access denied"),
            500: errorResponse("Unexpected server error"),
          },
        },
      },
      "/auth/login/resend-otp": {
        post: {
          tags: ["Auth"],
          summary: "Resend an admin login verification code",
          description:
            "Resends a login OTP using the active challenge ID and email. Does not require re-entering the password.",
          requestBody: {
            required: true,
            content: jsonContent(ref("LoginResendOtpRequest")),
          },
          responses: {
            200: successResponse("Verification code resent", ref("LoginOtpChallengeData")),
            400: errorResponse("Validation failed, expired challenge, or replaced challenge"),
            500: errorResponse("SMTP not configured or email delivery failed"),
          },
        },
      },
      "/auth/forgot-password/request": {
        post: {
          tags: ["Auth"],
          summary: "Send a password reset OTP",
          requestBody: {
            required: true,
            content: jsonContent(ref("ForgotPasswordRequest")),
          },
          responses: {
            200: successResponse("OTP request accepted", ref("MessageData")),
            400: errorResponse("Validation failed"),
            500: errorResponse("SMTP not configured or email delivery failed"),
          },
        },
      },
      "/auth/forgot-password/reset": {
        post: {
          tags: ["Auth"],
          summary: "Reset a password using email, portal, and OTP",
          requestBody: {
            required: true,
            content: jsonContent(ref("ForgotPasswordResetRequest")),
          },
          responses: {
            200: successResponse("Password reset completed", ref("PasswordResetResponseData")),
            400: errorResponse("Validation failed, wrong OTP, expired OTP, or no active reset request"),
            500: errorResponse("Unexpected server error"),
          },
        },
      },
      "/auth/logout": {
        post: {
          tags: ["Auth"],
          summary: "Logout the current user",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Logout successful", { type: "object", additionalProperties: false }),
            401: errorResponse("Authentication required"),
          },
        },
      },
      "/auth/me": {
        get: {
          tags: ["Auth"],
          summary: "Get the current authenticated user",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Authenticated user loaded", ref("AuthMeData")),
            401: errorResponse("Authentication required"),
          },
        },
      },
      "/admin/users": {
        get: {
          tags: ["Admin Users"],
          summary: "List users in the caller's visible scope",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/Page" }, { $ref: "#/components/parameters/PageSize" }],
          responses: {
            200: successResponse("Users loaded", ref("UserListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Admin Users"],
          summary: "Create a new internal user",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateUserRequest")),
          },
          responses: {
            201: successResponse("User created successfully", ref("User")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("User already exists or invalid scope assignment"),
          },
        },
      },
      "/admin/users/{userId}": {
        get: {
          tags: ["Admin Users"],
          summary: "Get a specific user",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/UserId" }],
          responses: {
            200: successResponse("User loaded", ref("User")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("User not found"),
          },
        },
        patch: {
          tags: ["Admin Users"],
          summary: "Update a specific user",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/UserId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateUserRequest")),
          },
          responses: {
            200: successResponse("User updated successfully", ref("User")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("User not found"),
            409: errorResponse("User already exists"),
          },
        },
      },
      "/admin/users/{userId}/roles": {
        post: {
          tags: ["Admin Users"],
          summary: "Assign roles to a user",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/UserId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("AssignRolesRequest")),
          },
          responses: {
            200: successResponse("User roles assigned successfully", ref("User")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("User not found"),
          },
        },
      },
      "/admin/users/{userId}/centers": {
        post: {
          tags: ["Admin Users"],
          summary: "Assign training centers to a user",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/UserId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("AssignCentersRequest")),
          },
          responses: {
            200: successResponse("User centers assigned successfully", ref("User")),
            400: errorResponse("Validation failed or center not found"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("User not found"),
          },
        },
      },
      "/masters/training-centers": {
        get: {
          tags: ["Masters"],
          summary: "List training centers in visible scope",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/Page" }, { $ref: "#/components/parameters/PageSize" }],
          responses: {
            200: successResponse("Training centers loaded", ref("TrainingCenterListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Masters"],
          summary: "Create a training center",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateTrainingCenterRequest")),
          },
          responses: {
            201: successResponse("Training center created successfully", ref("TrainingCenter")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Training center already exists"),
          },
        },
      },
      "/masters/training-centers/{centerId}": {
        patch: {
          tags: ["Masters"],
          summary: "Update a training center",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "centerId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateTrainingCenterRequest")),
          },
          responses: {
            200: successResponse("Training center updated successfully", ref("TrainingCenter")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Training center not found"),
            409: errorResponse("Training center conflict"),
          },
        },
        delete: {
          tags: ["Masters"],
          summary: "Delete a training center",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "centerId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Training center deleted successfully", ref("TrainingCenter")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Training center not found"),
            409: errorResponse("Training center is in use"),
          },
        },
      },
      "/masters/training-centers/{centerId}/verify": {
        post: {
          tags: ["Masters"],
          summary: "Verify a training center before SIDH readiness",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "centerId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Training center verified successfully", ref("TrainingCenter")),
            400: errorResponse("Training center is not verification-eligible"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Training center not found"),
          },
        },
      },
      "/masters/programs": {
        get: {
          tags: ["Masters"],
          summary: "List programs",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/Page" }, { $ref: "#/components/parameters/PageSize" }],
          responses: {
            200: successResponse("Programs loaded", ref("ProgramListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Masters"],
          summary: "Create a program",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateProgramRequest")),
          },
          responses: {
            201: successResponse("Program created successfully", ref("Program")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Program already exists"),
          },
        },
      },
      "/masters/learner-programs": {
        get: {
          tags: ["Masters"],
          summary: "List learner programs with their learner counts (admin only)",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Learner programs loaded", { type: "array", items: ref("LearnerProgram") }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Masters"],
          summary: "Add a learner program (admin only)",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent({
              type: "object",
              required: ["name"],
              properties: { name: { type: "string", minLength: 2, maxLength: 60 } },
            }),
          },
          responses: {
            201: successResponse("Learner program added", ref("LearnerProgram")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Program already exists"),
          },
        },
      },
      "/masters/learner-programs/{learnerProgramId}": {
        delete: {
          tags: ["Masters"],
          summary: "Delete an added learner program that has no learners (admin only)",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "learnerProgramId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Learner program deleted", {
              type: "object",
              required: ["learnerProgramId", "name"],
              properties: { learnerProgramId: { type: "string" }, name: { type: "string" } },
            }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Program not found"),
            409: errorResponse("Program has learners"),
          },
        },
      },
      "/masters/programs/{programId}": {
        patch: {
          tags: ["Masters"],
          summary: "Update a program",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "programId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateProgramRequest")),
          },
          responses: {
            200: successResponse("Program updated successfully", ref("Program")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Program not found"),
            409: errorResponse("Program already exists"),
          },
        },
        delete: {
          tags: ["Masters"],
          summary: "Delete a program",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "programId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Program deleted successfully", ref("Program")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Program not found"),
            409: errorResponse("Program is in use"),
          },
        },
      },
      "/masters/programs/{programId}/sync": {
        post: {
          tags: ["Masters"],
          summary: "Mark a program ready for SIDH sync",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "programId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Program marked ready for SIDH sync", ref("Program")),
            400: errorResponse("Program is not sync-eligible"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Program not found"),
          },
        },
      },
      "/masters/programs/{programId}/verify": {
        post: {
          tags: ["Masters"],
          summary: "Verify a program before SIDH readiness",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "programId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Program verified successfully", ref("Program")),
            400: errorResponse("Program is not verification-eligible"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Program not found"),
          },
        },
      },
      "/masters/sectors": {
        get: {
          tags: ["Masters"],
          summary: "List sectors",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/Page" }, { $ref: "#/components/parameters/PageSize" }],
          responses: {
            200: successResponse("Sectors loaded", ref("SectorListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Masters"],
          summary: "Create a sector",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateSectorRequest")),
          },
          responses: {
            201: successResponse("Sector created successfully", ref("Sector")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Sector already exists"),
          },
        },
      },
      "/masters/sectors/{sectorId}": {
        patch: {
          tags: ["Masters"],
          summary: "Update a sector",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "sectorId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateSectorRequest")),
          },
          responses: {
            200: successResponse("Sector updated successfully", ref("Sector")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Sector not found"),
            409: errorResponse("Sector code or name already exists"),
          },
        },
        delete: {
          tags: ["Masters"],
          summary: "Delete a sector",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "sectorId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Sector deleted successfully", ref("Sector")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Sector not found"),
            409: errorResponse("Sector is in use"),
          },
        },
      },
      "/masters/schemes": {
        get: {
          tags: ["Masters"],
          summary: "List schemes",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/Page" }, { $ref: "#/components/parameters/PageSize" }],
          responses: {
            200: successResponse("Schemes loaded", ref("SchemeListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Masters"],
          summary: "Create a scheme",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateSchemeRequest")),
          },
          responses: {
            201: successResponse("Scheme created successfully", ref("Scheme")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Scheme already exists"),
          },
        },
      },
      "/masters/schemes/{schemeId}": {
        patch: {
          tags: ["Masters"],
          summary: "Update a scheme",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "schemeId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateSchemeRequest")),
          },
          responses: {
            200: successResponse("Scheme updated successfully", ref("Scheme")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Scheme not found"),
          },
        },
        delete: {
          tags: ["Masters"],
          summary: "Delete a scheme",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "schemeId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Scheme deleted successfully", ref("Scheme")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Scheme not found"),
            409: errorResponse("Scheme is in use"),
          },
        },
      },
      "/masters/schemes/{schemeId}/sync": {
        post: {
          tags: ["Masters"],
          summary: "Mark a scheme ready for SIDH sync",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "schemeId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Scheme marked ready for SIDH sync", ref("Scheme")),
            400: errorResponse("Scheme is not sync-eligible"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Scheme not found"),
          },
        },
      },
      "/masters/schemes/{schemeId}/verify": {
        post: {
          tags: ["Masters"],
          summary: "Verify a scheme before SIDH readiness",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "schemeId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Scheme verified successfully", ref("Scheme")),
            400: errorResponse("Scheme is not verification-eligible"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Scheme not found"),
          },
        },
      },
      "/masters/courses": {
        get: {
          tags: ["Masters"],
          summary: "List courses",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/Page" }, { $ref: "#/components/parameters/PageSize" }],
          responses: {
            200: successResponse("Courses loaded", ref("CourseListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Masters"],
          summary: "Create a course mapping",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateCourseRequest")),
          },
          responses: {
            201: successResponse("Course created successfully", ref("Course")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Course mapping conflict"),
          },
        },
      },
      "/masters/courses/exports": {
        get: {
          tags: ["Masters"],
          summary: "Download the courses matching the list filters as Excel",
          security: [{ cookieAuth: [] }],
          parameters: queryParameters(["search", "status", "sectorId", "programId", "approvalStatus", "validOn"]),
          responses: {
            200: {
              description: "Excel course list",
              content: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/masters/courses/{courseId}": {
        patch: {
          tags: ["Masters"],
          summary: "Update a course mapping",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "courseId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateCourseRequest")),
          },
          responses: {
            200: successResponse("Course updated successfully", ref("Course")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Course not found"),
            409: errorResponse("Course mapping conflict"),
          },
        },
        delete: {
          tags: ["Masters"],
          summary: "Delete a course mapping",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "courseId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Course deleted successfully", ref("Course")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Course not found"),
            409: errorResponse("Course is in use"),
          },
        },
      },
      "/masters/courses/{courseId}/versions": {
        get: {
          tags: ["Masters"],
          summary: "List course mapping versions",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "courseId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: successResponse("Course versions loaded", { type: "array", items: ref("CourseVersion") }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/masters/courses/imports/template": {
        get: {
          tags: ["Masters"],
          summary: "Download the latest course bulk import Excel template",
          security: [{ cookieAuth: [] }],
          responses: {
            200: {
              description: "Excel template file",
              content: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/masters/courses/imports/template/options": {
        get: {
          tags: ["Masters"],
          summary: "List the values the course import template offers",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Course import template options loaded", { type: "object", additionalProperties: true }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/masters/courses/imports": {
        post: {
          tags: ["Masters"],
          summary: "Stage a bulk course workbook for row-level validation",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["file"],
                  properties: {
                    file: { type: "string", format: "binary" },
                  },
                },
              },
            },
          },
          responses: {
            201: successResponse("Course import staged successfully", ref("CourseImportJob")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/masters/courses/imports/{jobId}": {
        get: {
          tags: ["Masters"],
          summary: "Get a staged course import job summary",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/ImportJobId" }],
          responses: {
            200: successResponse("Course import job loaded", ref("CourseImportJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Import job not found"),
          },
        },
      },
      "/masters/courses/imports/{jobId}/rows": {
        get: {
          tags: ["Masters"],
          summary: "List row-level validation results for a staged course import",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/ImportJobId" },
            { $ref: "#/components/parameters/Page" },
            { $ref: "#/components/parameters/PageSize" },
          ],
          responses: {
            200: successResponse("Course import rows loaded", ref("CourseImportRowListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Import job not found"),
          },
        },
      },
      "/masters/courses/imports/{jobId}/commit": {
        post: {
          tags: ["Masters"],
          summary: "Commit valid rows from a staged course import",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/ImportJobId" }],
          responses: {
            200: successResponse("Course import committed successfully", ref("CourseImportJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Import job not found"),
            409: errorResponse("Import already committed"),
          },
        },
      },
      "/masters/sidh-batch-field-options": {
        get: {
          tags: ["Masters"],
          summary: "List SIDH batch field option values grouped by field",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("SIDH batch field options loaded", { type: "object", additionalProperties: true }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Masters"],
          summary: "Create a SIDH batch field option value",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent({ type: "object", additionalProperties: true }),
          },
          responses: {
            201: successResponse("SIDH batch field option created", { type: "object", additionalProperties: true }),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/masters/sidh-batch-field-options/{referenceValueId}": {
        patch: {
          tags: ["Masters"],
          summary: "Update a SIDH batch field option value",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "referenceValueId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: jsonContent({ type: "object", additionalProperties: true }),
          },
          responses: {
            200: successResponse("SIDH batch field option updated", { type: "object", additionalProperties: true }),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("SIDH batch field option not found"),
          },
        },
      },
      "/dashboard/summary": {
        get: {
          tags: ["Dashboard"],
          summary: "Get operator dashboard summary counts",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Dashboard summary loaded", { type: "object", additionalProperties: true }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/dashboard/center-overview": {
        get: {
          tags: ["Dashboard"],
          summary: "Get one page of a training center's sectors, courses or batches",
          security: [{ cookieAuth: [] }],
          parameters: queryParameters(["section", "page", "pageSize", "search", "status"]),
          responses: {
            200: successResponse("Center overview section loaded", { type: "object", additionalProperties: true }),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/dashboard/platform-overview": {
        get: {
          tags: ["Dashboard"],
          summary: "Get one page of the centers, sectors, courses, batches or activity across the platform",
          security: [{ cookieAuth: [] }],
          parameters: queryParameters(["section", "page", "pageSize", "search", "status", "entityType", "centerId"]),
          responses: {
            200: successResponse("Platform overview section loaded", { type: "object", additionalProperties: true }),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/dashboard/enrollment-analytics": {
        get: {
          tags: ["Dashboard"],
          summary: "Get enrollment figures by year, district, sector, program and center",
          security: [{ cookieAuth: [] }],
          parameters: queryParameters(["financialYear", "district", "sectorId", "programId", "centerId"]),
          responses: {
            200: successResponse("Enrollment analytics loaded", { type: "object", additionalProperties: true }),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/reference-data/candidate": {
        get: {
          tags: ["Reference Data"],
          summary: "Get candidate reference data",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Candidate reference data loaded", ref("CandidateReferenceData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/reference-data/portal-options": {
        get: {
          tags: ["Reference Data"],
          summary: "Cached portal options bootstrap (programs, sectors, schemes, courses, centers, enums)",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Portal options loaded", ref("CandidateReferenceData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/candidates": {
        get: {
          tags: ["Candidates"],
          summary: "List candidates in the caller's visible scope",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/Page" },
            { $ref: "#/components/parameters/PageSize" },
            { name: "search", in: "query", schema: { type: "string" } },
            { name: "programId", in: "query", schema: { type: "string" } },
            { name: "centerId", in: "query", schema: { type: "string" } },
            {
              name: "syncStatus",
              in: "query",
              schema: {
                type: "string",
                enum: ["not_queued", "queued", "processing", "synced", "failed", "manual_review", "linked", "ready_to_send", "needs_attention", "pending_sync"],
              },
              description:
                "One sync status, or a group: needs_attention (failed or manual_review), pending_sync (queued, processing, failed or manual_review, as the dashboard counts), ready_to_send (not yet sent or waiting).",
            },
            {
              name: "trainingStatus",
              in: "query",
              schema: { type: "string", enum: ["ongoing", "completed", "dropout", "not_started"] },
              description: "Filter by training status. Pass completedCourse=include as well to count learners who already completed a course, as the dashboard does.",
            },
            {
              name: "duplicateSidhId",
              in: "query",
              schema: { type: "string", enum: ["only"] },
              description: "only: learners whose NSDC_SIDH ID another visible learner record also has. NSDC_SIDH sees such records as one person.",
            },
            { name: "registrationMode", in: "query", schema: ref("CandidateRegistrationMode") },
            { name: "state", in: "query", schema: { type: "string" } },
            { name: "district", in: "query", schema: { type: "string" } },
            { name: "referenceCourseId", in: "query", schema: { type: "string" } },
            { name: "referenceSectorName", in: "query", schema: { type: "string" }, description: "Filter learners by Sector (reference only)." },
            { name: "gender", in: "query", schema: { type: "string" } },
            { name: "eligibleForBatchId", in: "query", schema: { type: "string" }, description: "When set, returns only learners eligible for enrollment in the given batch." },
            { name: "completedCourse", in: "query", schema: ref("CompletedCourseListMode"), description: "Default exclude hides learners who already completed a course." },
          ],
          responses: {
            200: successResponse("Candidates loaded", ref("CandidateListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Candidates"],
          summary: "Create a payload-first candidate record without calling SIDH directly",
          description: "Stores the candidate registration fields locally. The outbound SIDH worker later sends only PersonalDetails and ContactDetails to /api/user/v1/register/Candidate/v1; local locationDetails are not submitted to SIDH.",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateCandidateRequest")),
          },
          responses: {
            201: successResponse("Candidate created successfully", ref("Candidate")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Duplicate candidate"),
          },
        },
      },
      "/candidates/{candidateId}": {
        get: {
          tags: ["Candidates"],
          summary: "Get a specific candidate",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/CandidateId" }],
          responses: {
            200: successResponse("Candidate loaded", ref("Candidate")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Candidate not found"),
          },
        },
        patch: {
          tags: ["Candidates"],
          summary: "Update a specific candidate",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/CandidateId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateCandidateRequest")),
          },
          responses: {
            200: successResponse("Candidate updated successfully", ref("Candidate")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Candidate not found"),
            409: errorResponse("Duplicate candidate"),
          },
        },
        delete: {
          tags: ["Candidates"],
          summary: "Delete a candidate that has not been synced to SIDH",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/CandidateId" }],
          responses: {
            200: successResponse("Candidate deleted successfully", ref("Candidate")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Candidate not found"),
            409: errorResponse("Candidate cannot be deleted after SIDH sync"),
          },
        },
      },
      "/candidates/exports": {
        get: {
          tags: ["Candidates"],
          summary: "Download the learners matching the list filters as Excel",
          security: [{ cookieAuth: [] }],
          parameters: queryParameters(["search", "programId", "centerId", "referenceCourseId", "referenceSectorName", "state", "district", "gender", "syncStatus", "trainingStatus", "duplicateSidhId", "registrationMode", "eligibleForBatchId", "completedCourse", "registeredFrom", "registeredTo"]),
          responses: {
            200: {
              description: "Excel learner list",
              content: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/candidates/link-existing-sidh": {
        post: {
          tags: ["Candidates"],
          summary: "Link an already-existing SIDH candidate using SIDH candidate ID and mobile number",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("LinkExistingSidhCandidateRequest")),
          },
          responses: {
            201: successResponse("Existing SIDH candidate linked successfully", ref("Candidate")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("SIDH candidate already linked or duplicate found"),
          },
        },
      },
      "/candidates/link-existing-sidh/bulk": {
        post: {
          tags: ["Candidates"],
          summary: "Link many already-registered SIDH candidates from an Excel file",
          description: "Columns: SIDH Candidate ID, Full Name, Mobile, DOB (DD/MM/YYYY), Program, Center Name. Up to 2,000 rows. Use mode=preview to check the file without saving and mode=commit to link. Rows with errors are skipped and the rest are saved. Nothing is sent to SIDH.",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["file", "mode"],
                  properties: {
                    file: { type: "string", format: "binary" },
                    mode: { type: "string", enum: ["preview", "commit"] },
                  },
                },
              },
            },
          },
          responses: {
            200: successResponse("Learner link file processed", {
              type: "object",
              required: ["mode", "totalRows", "counts", "rows"],
              properties: {
                mode: { type: "string", enum: ["preview", "commit"] },
                totalRows: { type: "integer", minimum: 0 },
                counts: {
                  type: "object",
                  required: ["create", "attach", "move", "unchanged", "error"],
                  properties: {
                    create: { type: "integer", minimum: 0 },
                    attach: { type: "integer", minimum: 0 },
                    move: { type: "integer", minimum: 0 },
                    unchanged: { type: "integer", minimum: 0 },
                    error: { type: "integer", minimum: 0 },
                  },
                },
                rows: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["rowNumber", "sidhCandidateId", "fullName", "outcome", "message"],
                    properties: {
                      rowNumber: { type: "integer", minimum: 2 },
                      sidhCandidateId: { type: "string" },
                      fullName: { type: "string" },
                      outcome: { type: "string", enum: ["create", "attach", "move", "unchanged", "error"] },
                      message: { type: "string" },
                    },
                  },
                },
              },
            }),
            400: errorResponse("File missing, unreadable, or over the row limit"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/candidates/sync/bulk": {
        post: {
          tags: ["Candidates"],
          summary: "Queue multiple saved candidates for Skill India delivery",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("BulkQueueCandidateSyncRequest")),
          },
          responses: {
            201: successResponse("Candidates queued for Skill India delivery", {
              type: "object",
              required: ["requestedCount", "queuedCount", "skippedCount", "items"],
              properties: {
                requestedCount: { type: "integer", minimum: 0 },
                queuedCount: { type: "integer", minimum: 0 },
                skippedCount: { type: "integer", minimum: 0 },
                items: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["candidateId", "status", "message"],
                    properties: {
                      candidateId: { type: "string" },
                      status: { type: "string", enum: ["queued", "skipped"] },
                      message: { type: "string" },
                    },
                  },
                },
              },
            }),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/candidates/imports/template": {
        get: {
          tags: ["Candidates"],
          summary: "Download the latest candidate bulk import Excel template",
          security: [{ cookieAuth: [] }],
          responses: {
            200: {
              description: "Excel template file",
              content: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/candidates/imports/template/options": {
        get: {
          tags: ["Candidates"],
          summary: "List the sectors, courses and centers the import template offers",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Candidate import template options loaded", { type: "object", additionalProperties: true }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/candidates/imports": {
        post: {
          tags: ["Candidates"],
          summary: "Stage a bulk candidate workbook for row-level validation",
          description: "Accepts a file-only multipart upload. Optional programId, centerId, and registrationMode fields may be sent, but missing/null/blank values are valid and default internally.",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: ref("CandidateImportRequest"),
              },
            },
          },
          responses: {
            201: successResponse("Candidate import staged successfully", ref("CandidateImportJob")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/candidates/imports/{jobId}": {
        get: {
          tags: ["Candidates"],
          summary: "Get a staged candidate import job summary",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/ImportJobId" }],
          responses: {
            200: successResponse("Candidate import job loaded", ref("CandidateImportJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Import job not found"),
          },
        },
      },
      "/candidates/imports/{jobId}/rows": {
        get: {
          tags: ["Candidates"],
          summary: "List row-level validation results for a staged import",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/ImportJobId" },
            { $ref: "#/components/parameters/Page" },
            { $ref: "#/components/parameters/PageSize" },
          ],
          responses: {
            200: successResponse("Candidate import rows loaded", ref("CandidateImportRowListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Import job not found"),
          },
        },
      },
      "/candidates/imports/{jobId}/commit": {
        post: {
          tags: ["Candidates"],
          summary: "Commit valid staged import rows into candidate records",
          description: "Commit saves valid rows locally only. Operators queue selected candidates separately through /candidates/{candidateId}/sync or /candidates/sync/bulk.",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/ImportJobId" }],
          responses: {
            200: successResponse("Candidate import committed successfully", ref("CandidateImportJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Import job not found"),
            409: errorResponse("Import job already committed"),
          },
        },
      },
      "/candidates/{candidateId}/sync": {
        post: {
          tags: ["Candidates"],
          summary: "Queue a candidate for SIDH registration sync",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/CandidateId" }],
          responses: {
            201: successResponse("Candidate sync queued successfully", ref("SyncJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Candidate not found"),
            409: errorResponse("Sync already queued or not required"),
          },
        },
      },
      "/batches/exports": {
        get: {
          tags: ["Batches"],
          summary: "Download every batch in the caller's visible scope as an Excel list",
          security: [{ cookieAuth: [] }],
          responses: {
            200: {
              description: "Excel batch list",
              content: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/batches": {
        get: {
          tags: ["Batches"],
          summary: "List batches in the caller's visible scope",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/Page" },
            { $ref: "#/components/parameters/PageSize" },
            { name: "search", in: "query", schema: { type: "string" } },
            { name: "courseId", in: "query", schema: { type: "string" } },
            { name: "schemeId", in: "query", schema: { type: "string" } },
            { name: "centerId", in: "query", schema: { type: "string" } },
            { name: "status", in: "query", schema: { type: "string", enum: ["draft", "ready", "active", "completed", "cancelled"] } },
            { name: "syncStatus", in: "query", schema: { type: "string", enum: ["not_synced", "queued", "processing", "synced", "failed", "manual_review", "cancelled"] } },
          ],
          responses: {
            200: successResponse("Batches loaded", ref("BatchListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
        post: {
          tags: ["Batches"],
          summary: "Create a new batch",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateBatchRequest")),
          },
          responses: {
            201: successResponse("Batch created successfully", ref("Batch")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Batch code exists or candidate overlap detected"),
          },
        },
      },
      "/batches/{batchId}": {
        get: {
          tags: ["Batches"],
          summary: "Get a batch including aligned candidates and sync state",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          responses: {
            200: successResponse("Batch loaded", ref("Batch")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
        patch: {
          tags: ["Batches"],
          summary: "Update a batch",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("UpdateBatchRequest")),
          },
          responses: {
            200: successResponse("Batch updated successfully", ref("Batch")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
        delete: {
          tags: ["Batches"],
          summary: "Delete an unpushed batch and its learner assignments",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/BatchId" },
            {
              name: "confirmedNotOnSidh",
              in: "query",
              required: false,
              schema: { type: "boolean", default: false },
              description: "Needed when SIDH gave no clear answer to a push: someone looked at the NSDC_SIDH portal and the batch is not there.",
            },
          ],
          responses: {
            200: successResponse("Batch deleted successfully", { type: "object", additionalProperties: true }),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
            409: errorResponse("Batch is on SIDH, is being sent there, or may be there and nobody has checked"),
          },
        },
      },
      "/batches/{batchId}/candidates": {
        post: {
          tags: ["Batches"],
          summary: "Add candidates to a batch",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("AddCandidatesToBatchRequest")),
          },
          responses: {
            200: successResponse("Candidates added to batch", ref("Batch")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
            409: errorResponse("Candidate overlap, batch full or cancelled, already enrolled on SIDH, being sent, or SIDH's last answer was unclear"),
          },
        },
        delete: {
          tags: ["Batches"],
          summary: "Remove all removable learners from a batch",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          responses: {
            200: successResponse("Removable learners deleted from batch", ref("Batch")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
            409: errorResponse("The list is being sent to SIDH, or SIDH's last answer was unclear"),
          },
        },
      },
      "/batches/{batchId}/candidates/{candidateId}": {
        delete: {
          tags: ["Batches"],
          summary: "Remove a candidate from a batch",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }, { $ref: "#/components/parameters/CandidateId" }],
          responses: {
            200: successResponse("Candidate removed from batch", ref("Batch")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch or batch candidate not found"),
            409: errorResponse("Learner is enrolled on SIDH, the list is being sent, or SIDH's last answer was unclear"),
          },
        },
      },
      "/batches/{batchId}/sync": {
        post: {
          tags: ["Batches"],
          summary: "Queue a batch for SIDH batch creation sync",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: false,
            content: jsonContent(ref("BatchSyncRequest")),
          },
          responses: {
            200: successResponse("Batch sync queued", ref("BatchStatus")),
            400: errorResponse("Validation failed or batch is not sync-eligible"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
            409: errorResponse("SIDH may already have this batch; look at the portal and send confirmedNotOnSidh"),
          },
        },
      },
      "/batches/{batchId}/link-sidh": {
        post: {
          tags: ["Batches"],
          summary: "Connect a batch to one that already exists on SIDH, without creating it",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: jsonContent({
              type: "object",
              required: ["sidhBatchId"],
              properties: { sidhBatchId: { oneOf: [{ type: "string" }, { type: "integer" }], example: 4049550 } },
            }),
          },
          responses: {
            200: successResponse("Batch linked to existing SIDH batch", ref("BatchStatus")),
            400: errorResponse("Not a SIDH batch number, or the batch is not sync-eligible"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
            409: errorResponse("Another batch has this ID, this batch has a different one, or it is being sent"),
          },
        },
      },
      "/batches/{batchId}/enrollment-jobs": {
        post: {
          tags: ["Batches"],
          summary: "Stage selected learners for batch enrollment validation",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CreateBatchEnrollmentJobRequest")),
          },
          responses: {
            201: successResponse("Batch enrollment staged successfully", ref("BatchEnrollmentJob")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
      },
      "/batches/{batchId}/enrollment-jobs/template": {
        get: {
          tags: ["Batches"],
          summary: "Download eligible learners for bulk batch enrollment",
          description:
            'Returns an Excel workbook for the selected batch. Set "Enroll?" to Yes for learners to stage.',
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/BatchId" },
            { name: "completedCourse", in: "query", schema: ref("CompletedCourseListMode") },
          ],
          responses: {
            200: {
              description: "Batch enrollment workbook",
              content: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            400: errorResponse("Eligible learner export is too large"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
      },
      "/batches/{batchId}/enrollment-jobs/import": {
        post: {
          tags: ["Batches"],
          summary: "Upload and stage a bulk batch enrollment workbook",
          description:
            "Validates workbook metadata and stages selected learners through the same eligibility checks as manual enrollment. Same-course files can be retargeted only when retargetToSelectedBatch=true.",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["file"],
                  properties: {
                    file: {
                      type: "string",
                      format: "binary",
                      description: "Completed .xlsx workbook downloaded for this batch (maximum 10 MB)",
                    },
                    retargetToSelectedBatch: {
                      type: "string",
                      enum: ["true", "false"],
                      description: "Set true to enroll a same-course workbook into the selected batch after operator confirmation",
                    },
                  },
                },
              },
            },
          },
          responses: {
            201: successResponse("Batch enrollment workbook staged successfully", ref("BatchEnrollmentJob")),
            400: errorResponse("Workbook validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
      },
      "/batches/enrollment-distribute/template": {
        get: {
          tags: ["Batches"],
          summary: "Download eligible learners for filling multiple same-center batches",
          security: [{ cookieAuth: [] }],
          parameters: [
            {
              name: "batchIds",
              in: "query",
              required: true,
              schema: { type: "array", items: { type: "string" } },
              style: "form",
              explode: true,
              description: "Batch IDs that share the same course and training center",
            },
          ],
          responses: {
            200: {
              description: "Multi-batch enrollment workbook",
              content: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            400: errorResponse("Selected batches are not in the same course and center, or export is too large"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
      },
      "/batches/enrollment-distribute/import": {
        post: {
          tags: ["Batches"],
          summary: "Upload a multi-batch workbook and stage learners into remaining seats",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["file", "batchIds"],
                  properties: {
                    file: {
                      type: "string",
                      format: "binary",
                      description: "Completed multi-batch .xlsx workbook (maximum 10 MB)",
                    },
                    batchIds: {
                      type: "string",
                      description: "JSON array of target batch IDs in fill order",
                    },
                  },
                },
              },
            },
          },
          responses: {
            201: successResponse("Multi-batch enrollment workbook staged successfully", ref("MultiBatchEnrollmentImportResult")),
            400: errorResponse("Workbook validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
      },
      "/batches/enrollment-distribute/commit": {
        post: {
          tags: ["Batches"],
          summary: "Commit staged multi-batch enrollment jobs",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: jsonContent(ref("MultiBatchEnrollmentCommitRequest")),
          },
          responses: {
            200: successResponse("Multi-batch enrollment committed successfully", ref("MultiBatchEnrollmentCommitResult")),
            400: errorResponse("No valid rows to commit"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch enrollment job not found"),
            409: errorResponse("Enrollment job already committed"),
          },
        },
      },
      "/batches/{batchId}/enrollment-jobs/{jobId}": {
        get: {
          tags: ["Batches"],
          summary: "Get a staged batch enrollment job summary",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }, { $ref: "#/components/parameters/BatchEnrollmentJobId" }],
          responses: {
            200: successResponse("Batch enrollment job loaded", ref("BatchEnrollmentJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch enrollment job not found"),
          },
        },
      },
      "/batches/{batchId}/enrollment-jobs/{jobId}/rows": {
        get: {
          tags: ["Batches"],
          summary: "List row-level validation results for a staged batch enrollment job",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/BatchId" },
            { $ref: "#/components/parameters/BatchEnrollmentJobId" },
            { $ref: "#/components/parameters/Page" },
            { $ref: "#/components/parameters/PageSize" },
            { name: "status", in: "query", schema: { type: "string", enum: ["valid", "invalid", "duplicate", "committed", "skipped"] } },
          ],
          responses: {
            200: successResponse("Batch enrollment rows loaded", ref("BatchEnrollmentRowListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch enrollment job not found"),
          },
        },
      },
      "/batches/{batchId}/enrollment-jobs/{jobId}/commit": {
        post: {
          tags: ["Batches"],
          summary: "Commit valid staged enrollment rows into the batch",
          description: "Enrolls valid staged learners into the batch and queues SIDH enrollment sync when the batch is already synced.",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }, { $ref: "#/components/parameters/BatchEnrollmentJobId" }],
          responses: {
            200: successResponse("Batch enrollment committed successfully", ref("BatchEnrollmentJob")),
            400: errorResponse("No valid rows to commit"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch enrollment job not found"),
            409: errorResponse("Enrollment job already committed"),
          },
        },
      },
      "/batches/{batchId}/enrollment-sync": {
        post: {
          tags: ["Batches"],
          summary: "Queue enrollment sync for eligible candidates in a batch",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: false,
            content: jsonContent(ref("EnrollmentSyncRequest")),
          },
          responses: {
            200: successResponse("Enrollment sync queued", ref("BatchStatus")),
            400: errorResponse("Batch or candidate sync prerequisites are not met"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
            409: errorResponse("Remote batch is cancelled"),
          },
        },
      },
      "/batches/{batchId}/status": {
        get: {
          tags: ["Batches"],
          summary: "Get batch sync and enrollment status",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          responses: {
            200: successResponse("Batch status loaded", ref("BatchStatus")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
        post: {
          tags: ["Batches"],
          summary: "Bring the SIDH stage up to date with every answer SIDH has given; it only moves forward",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          responses: {
            200: successResponse("Batch SIDH lifecycle status refreshed", ref("BatchStatus")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
      },
      "/batches/{batchId}/assessment": {
        post: {
          tags: ["Batches"],
          summary: "Submit training, assessment, and certification details to SIDH",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("TrainingAssessmentSubmissionRequest")),
          },
          responses: {
            200: successResponse("Training and assessment data submitted to SIDH", ref("AssessmentSubmissionResult")),
            400: errorResponse("Values are missing or a learner is missing, unknown or repeated; nothing was sent"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Already assessed, cancelled, being sent, or linked to another SIDH batch"),
            502: errorResponse("SIDH gave no clear answer, so it may or may not have saved the assessment"),
          },
        },
      },
      "/batches/{batchId}/certificates": {
        post: {
          tags: ["Batches"],
          summary: "Generate a SIDH certificate for a batch candidate",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: jsonContent(ref("CertificateGenerationRequest")),
          },
          responses: {
            200: successResponse("Certificate generation requested in SIDH", ref("SidhOperationResult")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            409: errorResponse("Remote SIDH state rejected the request"),
          },
        },
        get: {
          tags: ["Batches"],
          summary: "Download a generated SIDH certificate PDF",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/BatchId" },
            { name: "candidateId", in: "query", required: true, schema: { type: "string" } },
            { name: "type", in: "query", required: false, schema: { type: "string", default: "externalcertificate" } },
          ],
          responses: {
            200: {
              description: "Certificate PDF downloaded",
              content: {
                "application/pdf": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Certificate not found"),
          },
        },
      },
      "/batches/{batchId}/certificates/zip": {
        post: {
          tags: ["Batches"],
          summary: `Download generated SIDH certificates as a ZIP, up to ${MAX_CERTIFICATES_PER_ZIP} learners at a time`,
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["candidateIds"],
                  properties: {
                    candidateIds: {
                      type: "array",
                      minItems: 1,
                      maxItems: MAX_CERTIFICATES_PER_ZIP,
                      items: { type: "string" },
                      description: "SIDH or local candidate IDs",
                    },
                    type: { type: "string", default: "externalcertificate" },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: `ZIP archive of certificate PDFs named FirstName_Can_SIDHId. Learners without a certificate are listed in ${MISSING_CERTIFICATES_FILE} and in the x-certificate-failures header`,
              content: {
                "application/zip": {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            502: errorResponse("Unable to download certificates from SIDH"),
          },
        },
      },
      "/batches/{batchId}/attendance-summary": {
        get: {
          tags: ["Attendance"],
          summary: "Get attendance totals and assessment readiness for a batch",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/BatchId" }],
          responses: {
            200: successResponse("Batch attendance summary loaded", ref("AttendanceSummary")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Batch not found"),
          },
        },
      },
      "/attendance/imports": {
        post: {
          tags: ["Attendance"],
          summary: "Stage an attendance workbook for row-level validation",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: ref("AttendanceImportRequest"),
              },
            },
          },
          responses: {
            201: successResponse("Attendance import staged", ref("AttendanceImportJob")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/attendance/imports/{jobId}": {
        get: {
          tags: ["Attendance"],
          summary: "Get a staged attendance import job",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/AttendanceImportJobId" }],
          responses: {
            200: successResponse("Attendance import loaded", ref("AttendanceImportJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Attendance import not found"),
          },
        },
      },
      "/attendance/imports/{jobId}/commit": {
        post: {
          tags: ["Attendance"],
          summary: "Commit a validated attendance import",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/AttendanceImportJobId" }],
          requestBody: {
            required: false,
            content: jsonContent(ref("AttendanceCommitRequest")),
          },
          responses: {
            200: successResponse("Attendance import committed", ref("AttendanceImportJob")),
            400: errorResponse("Import validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Attendance import not found"),
            409: errorResponse("Attendance records already exist for one or more rows"),
          },
        },
      },
      "/sync/health": {
        get: {
          tags: ["Sync Jobs"],
          summary: "Queue depth, throughput, and circuit-breaker health for SIDH push workers",
          security: [{ cookieAuth: [] }],
          responses: {
            200: successResponse("Sync health", ref("SyncHealthData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/sync/jobs": {
        get: {
          tags: ["Sync Jobs"],
          summary: "List sync jobs in the caller's visible scope",
          security: [{ cookieAuth: [] }],
          parameters: [
            { $ref: "#/components/parameters/Page" },
            { $ref: "#/components/parameters/PageSize" },
            { name: "entityType", in: "query", schema: { type: "string", enum: ["candidate"] } },
            { name: "status", in: "query", schema: ref("SyncJobStatus") },
          ],
          responses: {
            200: successResponse("Sync jobs loaded", ref("SyncJobListData")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/sync/jobs/replay": {
        post: {
          tags: ["Sync Jobs"],
          summary: "Replay dead-letter or failed candidate sync jobs",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: false,
            content: jsonContent(ref("ReplaySyncJobsRequest")),
          },
          responses: {
            200: successResponse("Dead-letter sync jobs replayed", ref("ReplaySyncJobsResult")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/sync/jobs/process": {
        post: {
          tags: ["Sync Jobs"],
          summary: "Process queued sync jobs",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: false,
            content: jsonContent(ref("ProcessSyncJobsRequest")),
          },
          responses: {
            200: successResponse("Sync jobs processed", ref("ProcessSyncJobsResult")),
            400: errorResponse("Validation failed"),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
          },
        },
      },
      "/sync/jobs/{jobId}": {
        get: {
          tags: ["Sync Jobs"],
          summary: "Get details for a specific sync job",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/SyncJobId" }],
          responses: {
            200: successResponse("Sync job loaded", ref("SyncJobDetail")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Sync job not found"),
          },
        },
      },
      "/sync/jobs/{jobId}/retry": {
        post: {
          tags: ["Sync Jobs"],
          summary: "Re-queue a failed or manual-review sync job",
          security: [{ cookieAuth: [] }],
          parameters: [{ $ref: "#/components/parameters/SyncJobId" }],
          responses: {
            200: successResponse("Sync job re-queued successfully", ref("SyncJob")),
            401: errorResponse("Authentication required"),
            403: errorResponse("Forbidden"),
            404: errorResponse("Sync job not found"),
            409: errorResponse("Sync job is currently processing"),
          },
        },
      },
      "/health": {
        get: {
          tags: ["Health"],
          summary: "Liveness probe",
          responses: {
            200: successResponse("Service is healthy", ref("HealthData")),
          },
        },
      },
      "/health/ready": {
        get: {
          tags: ["Health"],
          summary: "Readiness probe",
          responses: {
            200: successResponse("Service readiness checked", ref("ReadinessData")),
            500: errorResponse("Unexpected server error"),
          },
        },
      },
      "/openapi": {
        get: {
          tags: ["Docs"],
          summary: "Return the machine-readable OpenAPI document",
          responses: {
            200: {
              description: "OpenAPI document",
              content: jsonContent(ref("OpenApiDocument")),
            },
          },
        },
      },
    },
  };
}