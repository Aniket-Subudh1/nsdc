import { constants, publicEncrypt } from "node:crypto";

import { Agent, fetch as undiciFetch } from "undici";

import { type AppEnv, getEnv, getSidhCredentials } from "@/lib/server/env";
import { ApiError } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { SidhApiTransactionModel, truncateTransactionPayload } from "@/lib/server/models/sidh-api-transaction";
import { resolveSidhBatchId } from "@/lib/server/sidh-payload";
import {
  normalizeBatchCreationPayload,
  normalizeCandidateRegistrationPayload,
  normalizeTrainingAssessmentPayload,
} from "@/lib/server/sidh-outbound";

export type CandidateRegistrationPayload = {
  PersonalDetails: {
    DOB: string;
    FatherName?: string;
    FirstName: string;
    Gender?: string;
    GuardianName?: string;
    NamePrefix?: string;
  };
  ContactDetails: {
    CountryCode: string;
    Email?: string;
    Phone: string;
  };
};

export type BatchCreationPayload = {
  assessmentEndDate: string;
  assessmentMode: string;
  assessmentStartDate: string;
  batchEndDate: string;
  batchEndTime: string;
  batchFee: {
    totalFees: number;
  };
  batchName: string;
  batchStartDate: string;
  batchStartTime: string;
  batchType: string;
  courseId: string;
  createdSource: string;
  feePaidBy: string;
  schemeId: string;
  schemeReferenceId: string;
  schemeType: string;
  size: number;
  skillingcategory: {
    id: number;
    name: string;
    scheme: string;
  };
  tcId: string;
  tpId?: string;
  trainingHoursPerDay: number;
  type: string;
};

export type EnrollmentPayload = {
  batchId: number | string;
  candidateIds: string[];
};

export type TrainingAssessmentPayload = {
  batchId: number | string;
  candidates: Array<{
    assessmentDetails: {
      assessmentAgency: string;
      assessmentDataUploadedOn: string;
      assessmentPercentage: number;
      assessmentStatus: string;
      assessorID: string;
      assessorName: string;
      grade?: string;
    };
    candidateID: string;
    certificationDetails: {
      certificationDate: string;
      certificationName: string;
      certifyingAgency: string;
      isCertified: boolean;
    };
    trainingDetails: {
      attendance: number;
      trainingStatus: string;
    };
  }>;
};

export type CertificateGenerationPayload = {
  batchId: number | string;
  userName: string;
};

export type CertificateDownloadPayload = {
  batchId: number | string;
  candidateId: string;
  type?: string;
};

export type RegisterCandidateInput = {
  attemptId: string;
  payload: CandidateRegistrationPayload;
  syncJobId: string;
};

export type CreateBatchInput = {
  attemptId: string;
  payload: BatchCreationPayload;
  syncJobId: string;
};

export type EnrollCandidateInput = {
  attemptId: string;
  payload: EnrollmentPayload;
  syncJobId: string;
};

export type SubmitTrainingAssessmentInput = {
  attemptId: string;
  payload: TrainingAssessmentPayload;
  syncJobId: string;
};

export type GenerateCertificateInput = {
  attemptId: string;
  payload: CertificateGenerationPayload;
  syncJobId: string;
};

export type DownloadCertificateInput = {
  attemptId: string;
  payload: CertificateDownloadPayload;
  syncJobId: string;
};

export type RegisterCandidateResult = {
  remoteCandidateId: string | null;
  responseBody: unknown;
  responseStatus: number;
};

export type CreateBatchResult = {
  remoteBatchId: string | null;
  responseBody: unknown;
  responseStatus: number;
};

export type EnrollCandidateResult = {
  remoteEnrollmentId: string | null;
  responseBody: unknown;
  responseStatus: number;
};

export type SubmitTrainingAssessmentResult = {
  responseBody: unknown;
  responseStatus: number;
};

export type GenerateCertificateResult = {
  responseBody: unknown;
  responseStatus: number;
};

export type DownloadCertificateResult = {
  contentType: string | null;
  fileName: string | null;
  responseBody: ArrayBuffer;
  responseStatus: number;
};

/** SIDH may have done what was asked although it did not say so: no answer, or a server error. */
const OUTCOME_UNKNOWN_CODES = ["SIDH_NETWORK_ERROR", "SIDH_SERVER_ERROR", "SIDH_TIMEOUT"];

export class SidhConnectorError extends Error {
  code: string;
  manualReview: boolean;
  remoteBatchId: string | null;
  remoteCandidateId: string | null;
  responseBody: unknown;
  retryable: boolean;
  status: number | null;
  /** The SIDH call that failed. Signing in can fail too, and then the real request was never sent. */
  operation: string | null;
  /** True when SIDH may have carried out this call. Its gateway answers 502 for work it goes on to finish. */
  outcomeUnknown: boolean;

  constructor(input: {
    code: string;
    manualReview?: boolean;
    message: string;
    operation?: string | null;
    outcomeUnknown?: boolean;
    remoteBatchId?: string | null;
    remoteCandidateId?: string | null;
    responseBody?: unknown;
    retryable?: boolean;
    status?: number | null;
  }) {
    super(input.message);
    this.code = input.code;
    this.manualReview = input.manualReview ?? false;
    this.remoteBatchId = input.remoteBatchId ?? null;
    this.remoteCandidateId = input.remoteCandidateId ?? null;
    this.responseBody = input.responseBody ?? null;
    this.retryable = input.retryable ?? false;
    this.status = input.status ?? null;
    this.operation = input.operation ?? null;
    this.outcomeUnknown = input.outcomeUnknown ?? OUTCOME_UNKNOWN_CODES.includes(input.code);
  }
}

export function toApiErrorFromSidh(error: SidhConnectorError) {
  const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 502;

  return new ApiError(status, error.code, error.message);
}

export type ConnectorSession = {
  accessToken: string | null;
  cookie: string | null;
  csrfToken: string;
};

type RequestOptions = {
  attemptId: string;
  body?: Record<string, unknown> | URLSearchParams;
  headers?: Record<string, string>;
  /** Tells a real confirmation from any other 200 reply, so the request log does not call it a success. */
  isConfirmed?: (payload: unknown) => boolean;
  operation: string;
  path: string;
  session?: ConnectorSession;
  syncJobId: string;
  timeoutMs?: number;
};

/**
 * Abstracts where the shared SIDH auth session (cookie + CSRF + access token) is cached.
 * The in-memory implementation below is used in dev/single-process mode. A Redis-backed
 * implementation (see lib/server/queue/sidh-session-store.ts) is injected in production so
 * every concurrent worker reuses one login instead of each bootstrapping its own session.
 */
export interface SidhSessionStore {
  getCached(): Promise<ConnectorSession | null>;
  /** Forces a fresh session. Concurrent callers must be deduped so only one refresh runs at a time. */
  refresh(bootstrap: () => Promise<ConnectorSession>): Promise<ConnectorSession>;
  clear(): Promise<void>;
}

export function createInMemorySidhSessionStore(): SidhSessionStore {
  let cached: ConnectorSession | null = null;
  let inFlight: Promise<ConnectorSession> | null = null;

  return {
    async getCached() {
      return cached;
    },
    async refresh(bootstrap) {
      if (!inFlight) {
        inFlight = bootstrap()
          .then((session) => {
            cached = session;
            return session;
          })
          .finally(() => {
            inFlight = null;
          });
      }

      return inFlight;
    },
    async clear() {
      cached = null;
    },
  };
}

type ConnectorDependencies = {
  env?: AppEnv;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  sessionStore?: SidhSessionStore;
};

/**
 * Keep-alive HTTP agent shared across every SIDH request in this process. Without this,
 * each of the 50k candidate pushes would pay a fresh TCP+TLS handshake.
 */
const sidhKeepAliveAgent = new Agent({
  connections: 128,
  keepAliveMaxTimeout: 60_000,
  keepAliveTimeout: 30_000,
  pipelining: 1,
});

const defaultSidhFetch = ((url: string | URL, init: RequestInit = {}) =>
  undiciFetch(url as never, { ...(init as Record<string, unknown>), dispatcher: sidhKeepAliveAgent } as never)) as unknown as typeof fetch;

function isAbortError(error: unknown) {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

const NOT_CONNECTED_CODES = ["EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "UND_ERR_CONNECT_TIMEOUT"];

/** The reason behind undici's "fetch failed", for example ECONNREFUSED. */
function getNetworkErrorCode(error: unknown) {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code ?? (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

/** Describes a call that got no answer. When the connection was never made, SIDH cannot have acted on it. */
function toNoAnswerError(error: unknown, operation: string, timeoutMs: number) {
  if (isAbortError(error)) {
    return new SidhConnectorError({ code: "SIDH_TIMEOUT", message: `SIDH ${operation} timed out after ${timeoutMs}ms`, operation, retryable: true });
  }
  const networkCode = getNetworkErrorCode(error);
  const message = error instanceof Error ? error.message : "Unable to reach SIDH";
  return new SidhConnectorError({
    code: "SIDH_NETWORK_ERROR",
    message: networkCode ? `${message} (${networkCode})` : message,
    operation,
    outcomeUnknown: !NOT_CONNECTED_CODES.includes(networkCode ?? ""),
    retryable: true,
  });
}

function normalizePublicKey(publicKey: string) {
  const trimmed = publicKey.trim();

  if (!trimmed) {
    throw new ApiError(500, "SIDH_KEY_MISSING", "SIDH public key bootstrap did not return a public key");
  }

  if (trimmed.includes("BEGIN PUBLIC KEY")) {
    const normalizedLines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    return normalizedLines.join("\n");
  }

  const compact = trimmed.replace(/\s+/g, "");
  const wrapped = compact.match(/.{1,64}/g)?.join("\n") ?? compact;
  return `-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----`;
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry));
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (/authorization|cookie|password|token|secret/i.test(key)) {
        return [key, "[REDACTED]"];
      }

      return [key, redactValue(entry)];
    }),
  );
}

function buildLoginPayload(username: string, encryptedPassword: string, tpId: string) {
  void tpId;

  return {
    password: encryptedPassword,
    userName: username,
  };
}

function buildAuthHeaders(session?: ConnectorSession) {
  return {
    ...(session?.accessToken ? { Authorization: session.accessToken } : {}),
    ...(session?.cookie ? { Cookie: session.cookie } : {}),
    ...(session?.csrfToken ? { "x-csrf-token": session.csrfToken } : {}),
  };
}

function getCookieHeader(headers: Headers) {
  const setCookies = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const cookieParts = (setCookies.length > 0 ? setCookies : (headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,\s]+=)/))
    .map((cookie) => cookie.split(";")[0]?.trim())
    .filter(Boolean);

  return cookieParts.length > 0 ? cookieParts.join("; ") : null;
}

function parseResponsePayload<T = unknown>(text: string, contentType: string | null): T | string {
  const trimmed = text.trim();

  if (!trimmed) {
    return {} as T;
  }

  const shouldParseJson = contentType?.toLowerCase().includes("json") || /^[\[{]/.test(trimmed);

  if (shouldParseJson) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return trimmed;
    }
  }

  return trimmed;
}

function extractErrorMessage(responseBody: unknown, fallbackMessage: string) {
  if (typeof responseBody === "string" && responseBody.trim()) {
    return responseBody.trim();
  }

  return (
    extractJsonValue<string>(responseBody, ["message", "Message", "error", "errorMessage"]) ?? fallbackMessage
  );
}

function extractFailedSidhPayloadMessage(payload: unknown) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as Record<string, unknown>;
  const outcome = record.success ?? record.Success ?? record.status ?? record.Status;
  const failed =
    outcome === false ||
    outcome === "false" ||
    (typeof outcome === "string" && ["failed", "failure", "error"].includes(outcome.toLowerCase()));

  if (!failed) {
    return null;
  }

  return extractErrorMessage(payload, "SIDH rejected the request");
}

function looksLikeDuplicateConflict(message: string) {
  const normalized = message.toLowerCase();
  // "Candidate CAN_1 does not exist" is a refusal, not "already there".
  if (/\b(?:not|never|cannot|can't|doesn't|didn't|no longer)\s+(?:\w+\s+)?exists?\b|\bnon-?existent\b/.test(normalized)) {
    return false;
  }
  return (
    normalized.includes("already") ||
    normalized.includes("duplicate") ||
    normalized.includes("exist") ||
    normalized.includes("conflict")
  );
}

function serializeRequestBody(body: RequestOptions["body"]) {
  if (!body) {
    return { contentType: null, payload: undefined as string | undefined, requestPayload: {} as unknown };
  }

  if (body instanceof URLSearchParams) {
    return {
      contentType: "application/x-www-form-urlencoded",
      payload: body.toString(),
      requestPayload: Object.fromEntries(body.entries()),
    };
  }

  return {
    contentType: "application/json",
    payload: JSON.stringify(body),
    requestPayload: body,
  };
}

function extractJsonValue<T = unknown>(payload: unknown, candidates: string[]): T | undefined {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }

  const record = payload as Record<string, unknown>;

  for (const candidate of candidates) {
    const direct = record[candidate];
    if (direct !== undefined) {
      return direct as T;
    }
  }

  if (record.data && typeof record.data === "object") {
    const nested = extractJsonValue<T>(record.data, candidates);
    if (nested !== undefined) {
      return nested;
    }
  }

  if (record.result && typeof record.result === "object") {
    const nested = extractJsonValue<T>(record.result, candidates);
    if (nested !== undefined) {
      return nested;
    }
  }

  return undefined;
}

function extractFileName(contentDisposition: string | null) {
  if (!contentDisposition) {
    return null;
  }

  const encodedFileName = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encodedFileName) {
    return decodeURIComponent(encodedFileName.replace(/^"|"$/g, ""));
  }

  return contentDisposition.match(/filename="?([^";]+)"?/i)?.[1] ?? null;
}

function coerceRemoteId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }

  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }

  return null;
}

export function extractRemoteCandidateId(payload: unknown) {
  const value = extractJsonValue<unknown>(payload, [
    "candidateId",
    "candidateID",
    "sidhCandidateId",
    "CandidateId",
    "CandidateID",
    "referenceId",
    "referenceID",
  ]);

  const coerced = coerceRemoteId(value);
  if (coerced) {
    return coerced;
  }

  const message =
    typeof payload === "string"
      ? payload
      : extractJsonValue<string>(payload, ["message", "Message", "error", "errorMessage"]);
  const candidateId = typeof message === "string" ? message.match(/\bCAN_[A-Za-z0-9_-]+\b/)?.[0] : undefined;

  return candidateId ?? null;
}

export function extractRemoteBatchId(payload: unknown) {
  const value = extractJsonValue<unknown>(payload, [
    "batchId",
    "batchID",
    "sidhBatchId",
    "BatchId",
    "BatchID",
  ]);

  const coerced = coerceRemoteId(value);
  if (coerced) {
    return coerced;
  }

  const message =
    typeof payload === "string"
      ? payload
      : extractJsonValue<string>(payload, ["message", "Message", "error", "errorMessage"]);

  if (typeof message === "string") {
    // SIDH batch IDs are numbers. Accepting any word here would read "Batch already exists" as the ID "already".
    const labeled = message.match(/\bbatch\s*(?:id)?\s*(?:[:=#-]\s*)?(\d{4,})\b/i)?.[1];
    if (labeled) {
      return labeled;
    }
  }

  return null;
}

export function extractRemoteEnrollmentId(payload: unknown) {
  const value = extractJsonValue<unknown>(payload, [
    "enrollmentId",
    "enrollmentID",
    "candidateBatchId",
    "candidateBatchID",
    "batchCandidateId",
  ]);

  return coerceRemoteId(value);
}

/** SIDH confirms an enrollment with "Candidates Enrolled Successfully". Any other 200 reply proves nothing. */
export function isEnrollmentConfirmed(payload: unknown) {
  return extractRemoteEnrollmentId(payload) !== null || /enrolled successfully/i.test(extractErrorMessage(payload, ""));
}

/**
 * SIDH confirms an assessment with "Updated batch with candidate in candidate collection". Sending it
 * again after any other 200 reply is safe: a batch that has an assessment takes no second one.
 */
export function isAssessmentConfirmed(payload: unknown) {
  const message = extractErrorMessage(payload, "");
  return !isWebPage(message) && /\b(updated batch|successfully)\b/i.test(message);
}

/** A maintenance or login page answers with status 200, but is not a reply from the SIDH API. */
function isWebPage(payload: unknown) {
  return typeof payload === "string" && /^\s*<(!doctype|html|\?xml)/i.test(payload);
}

function toUnconfirmedError(response: { payload: unknown; status: number }, code: string, operation: string, action: string) {
  return new SidhConnectorError({
    code,
    message: `NSDC_SIDH answered without confirming the ${action}: ${extractErrorMessage(response.payload, "empty reply").slice(0, 200)}`,
    operation,
    outcomeUnknown: true,
    responseBody: response.payload,
    retryable: true,
    status: response.status,
  });
}

/** What a logged SIDH reply says about the request it answered. */
export function readLoggedOutcome(row: { responsePayload?: unknown; responseStatus?: number | null; success?: boolean | null }) {
  const status = row.responseStatus ?? null;
  const message = extractErrorMessage(row.responsePayload, "");
  if (row.success) {
    return "accepted" as const;
  }
  // After an expired session the app signs in and sends the request again, so this was not the last word.
  if (status === null || isExpiredSessionReply(status, message) || (status >= 500 && !isPermanentSidhReply(message))) {
    return "unknown" as const;
  }
  return status < 300 && extractFailedSidhPayloadMessage(row.responsePayload) === null ? ("unknown" as const) : ("refused" as const);
}

function encryptPassword(password: string, publicKey: string, secretKey: string) {
  const normalizedSecret = secretKey.trim();

  try {
    const encryptedPassword = publicEncrypt(
      {
        key: normalizePublicKey(publicKey),
        oaepHash: "sha256",
        padding: constants.RSA_PKCS1_OAEP_PADDING,
      },
      Buffer.from(password, "utf8"),
    ).toString("base64");

    return `${encryptedPassword}${normalizedSecret}`;
  } catch {
    return `${Buffer.from(password, "utf8").toString("base64")}${normalizedSecret}`;
  }
}

async function logTransaction(input: {
  attemptId: string;
  endpoint: string;
  operation: string;
  requestHeaders: Record<string, string>;
  requestPayload: unknown;
  responseHeaders: Record<string, string>;
  responsePayload: unknown;
  responseStatus: number | null;
  success: boolean;
  syncJobId: string;
}) {
  let retentionDays = 90;
  try {
    retentionDays = Math.max(1, getEnv().SIDH_TXN_RETENTION_DAYS);
  } catch {
    // Tests and early boot may call the connector before env is fully wired.
  }

  // The log is a record of a call that has already happened. If writing it fails, the call must not be
  // reported as failed: the caller would send it again and SIDH would get it twice.
  try {
    await SidhApiTransactionModel.create({
      attemptId: input.attemptId,
      endpoint: input.endpoint,
      expiresAt: new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000),
      operation: input.operation,
      requestHeaders: truncateTransactionPayload(redactValue(input.requestHeaders)),
      requestPayload: truncateTransactionPayload(redactValue(input.requestPayload)),
      responseHeaders: truncateTransactionPayload(redactValue(input.responseHeaders)),
      responsePayload: truncateTransactionPayload(redactValue(input.responsePayload)),
      responseStatus: input.responseStatus,
      success: input.success,
      syncJobId: input.syncJobId,
      transactionId: createPrefixedId("txn"),
    });
  } catch (error) {
    console.error(`[SIDH log] could not record ${input.operation} (${input.attemptId})`, error);
  }
}

/**
 * NSDC_SIDH reports some broken rules with a 412 or 5xx status, which normally mean "temporary,
 * try again". These replies will never succeed on a retry: the data has to change first. Retrying
 * only delays the message and keeps the record locked, so they are treated as final rejections.
 * Each pattern is a reply NSDC_SIDH has actually sent.
 */
const PERMANENT_REPLY_PATTERNS = [
  /should not be modified/i, // 500 "Assessment Mode should not be modified while batch creating or updating"
  /must be either/i, // 500 "Training Status must be either Completed or Dropout"
  /batch is on stage/i, // 500 "Not able to enroll and update assessment details as batch is on stage - placement"
  /parsing time|cannot parse/i, // 400/500: a date or time NSDC_SIDH could not read
  /cannot be more than \d+ days in the past/i, // 412 "The selected batch start date cannot be more than 30 days in the past"
  /finding Scheme with reference id/i, // 412 "Error in finding Scheme with reference id:mongo: no documents in result"
];

export function isPermanentSidhReply(message: string) {
  return PERMANENT_REPLY_PATTERNS.some((pattern) => pattern.test(message));
}

/** SIDH answers an expired session with 401, 412, or 403 "Unauthorized : csrf". */
function isExpiredSessionReply(status: number, message: string) {
  return status === 401 || (status === 403 && /csrf/i.test(message)) || (status === 412 && !isPermanentSidhReply(message));
}

/** A fresh sign-in may fix these; anything else would only send the same request twice. */
function isSessionError(error: unknown): error is SidhConnectorError {
  return error instanceof SidhConnectorError && ["SIDH_AUTH_FAILED", "SIDH_PRECONDITION_FAILED"].includes(error.code);
}

function classifyError(responseStatus: number, responseBody: unknown, fallbackMessage: string, operation?: string) {
  const remoteCandidateId = extractRemoteCandidateId(responseBody);
  const remoteBatchId = extractRemoteBatchId(responseBody);
  const isDuplicateConflict =
    responseStatus === 409 ||
    ((responseStatus === 400 || responseStatus === 422) && looksLikeDuplicateConflict(fallbackMessage));

  if (responseStatus === 401 || (responseStatus === 403 && /csrf/i.test(fallbackMessage))) {
    return new SidhConnectorError({
      operation,
      code: "SIDH_AUTH_FAILED",
      message: fallbackMessage,
      responseBody,
      retryable: true,
      status: responseStatus,
    });
  }

  if (responseStatus === 403) {
    return new SidhConnectorError({
      operation,
      code: operation === "auth.login" ? "SIDH_LOGIN_REJECTED" : "SIDH_ACCESS_DENIED",
      manualReview: true,
      message:
        operation === "auth.login"
          ? "SIDH login was rejected. Verify SIDH username, password, and TP ID for the active environment."
          : fallbackMessage,
      responseBody,
      retryable: false,
      status: responseStatus,
    });
  }

  if (isDuplicateConflict) {
    return new SidhConnectorError({
      operation,
      code: "SIDH_CONFLICT",
      manualReview: remoteCandidateId === null && remoteBatchId === null,
      message: fallbackMessage,
      remoteBatchId,
      remoteCandidateId,
      responseBody,
      status: responseStatus,
    });
  }

  if (responseStatus === 412 && !isPermanentSidhReply(fallbackMessage)) {
    return new SidhConnectorError({
      operation,
      code: "SIDH_PRECONDITION_FAILED",
      message: fallbackMessage,
      responseBody,
      retryable: true,
      status: responseStatus,
    });
  }

  if (responseStatus === 406) {
    return new SidhConnectorError({
      operation,
      code: "SIDH_REMOTE_BATCH_CANCELLED",
      manualReview: true,
      message: fallbackMessage,
      responseBody,
      status: responseStatus,
    });
  }

  if (responseStatus >= 500 && !isPermanentSidhReply(fallbackMessage)) {
    return new SidhConnectorError({
      operation,
      code: "SIDH_SERVER_ERROR",
      message: fallbackMessage,
      responseBody,
      retryable: true,
      status: responseStatus,
    });
  }

  return new SidhConnectorError({
    operation,
    code: "SIDH_REQUEST_REJECTED",
    manualReview: true,
    message: fallbackMessage,
    responseBody,
    status: responseStatus,
  });
}

export function createSidhConnector(dependencies: ConnectorDependencies = {}) {
  const env = dependencies.env ?? getEnv();
  const fetchImpl = dependencies.fetchImpl ?? defaultSidhFetch;
  const requestTimeoutMs = dependencies.requestTimeoutMs ?? env.SIDH_REQUEST_TIMEOUT_MS;
  // Enrollment and assessment carry a whole batch in one call.
  const longRequestTimeoutMs = dependencies.requestTimeoutMs ?? env.SIDH_LONG_REQUEST_TIMEOUT_MS;
  const sessionStore = dependencies.sessionStore ?? createInMemorySidhSessionStore();
  const credentials = getSidhCredentials(env);

  async function fetchCsrfSession(syncJobId: string, attemptId: string, operation: string) {
    let csrfResponse: Response;

    try {
      csrfResponse = await fetchImpl(new URL("/api/user/v1", credentials.baseUrl).toString(), {
        headers: {
          Accept: "application/json",
        },
        method: "HEAD",
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (error) {
      await logTransaction({
        attemptId,
        endpoint: "/api/user/v1",
        operation,
        requestHeaders: { Accept: "application/json" },
        requestPayload: {},
        responseHeaders: {},
        responsePayload: { message: error instanceof Error ? error.message : "Unknown network error" },
        responseStatus: null,
        success: false,
        syncJobId,
      });

      throw toNoAnswerError(error, operation, requestTimeoutMs);
    }

    const csrfHeaders = Object.fromEntries(csrfResponse.headers.entries());

    await logTransaction({
      attemptId,
      endpoint: "/api/user/v1",
      operation,
      requestHeaders: { Accept: "application/json" },
      requestPayload: {},
      responseHeaders: csrfHeaders,
      responsePayload: {},
      responseStatus: csrfResponse.status,
      success: csrfResponse.ok,
      syncJobId,
    });

    if (!csrfResponse.ok) {
      throw classifyError(csrfResponse.status, {}, "Unable to fetch SIDH CSRF token", operation);
    }

    const csrfToken = csrfResponse.headers.get("x-csrf-token")?.trim();

    if (!csrfToken) {
      throw new SidhConnectorError({
        code: "SIDH_CSRF_MISSING",
        manualReview: true,
        message: "SIDH CSRF bootstrap did not return x-csrf-token",
      });
    }

    return {
      accessToken: null,
      cookie: getCookieHeader(csrfResponse.headers),
      csrfToken,
    } satisfies ConnectorSession;
  }

  async function requestJson(options: RequestOptions): Promise<{ headers: Headers; payload: unknown; status: number }> {
    const url = new URL(options.path, credentials.baseUrl).toString();
    const timeoutMs = options.timeoutMs ?? requestTimeoutMs;
    const serializedBody = serializeRequestBody(options.body);
    const requestHeaders = {
      Accept: "application/json",
      ...buildAuthHeaders(options.session),
      ...(serializedBody.contentType ? { "Content-Type": serializedBody.contentType } : {}),
      ...(options.headers ?? {}),
    };

    try {
      const response = await fetchImpl(url, {
        body: serializedBody.payload,
        headers: requestHeaders,
        method: options.headers?.["x-http-method"] ?? (options.body ? "POST" : "GET"),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const responseHeaders = Object.fromEntries(response.headers.entries());
      const text = await response.text();
      const payload = parseResponsePayload(text, response.headers.get("content-type"));

      await logTransaction({
        attemptId: options.attemptId,
        endpoint: options.path,
        operation: options.operation,
        requestHeaders,
        requestPayload: serializedBody.requestPayload,
        responseHeaders,
        responsePayload: payload,
        responseStatus: response.status,
        // SIDH sometimes answers 200 with "success": false in the body.
        success: response.ok && extractFailedSidhPayloadMessage(payload) === null && (options.isConfirmed?.(payload) ?? true),
        syncJobId: options.syncJobId,
      });

      if (!response.ok) {
        const message = extractErrorMessage(payload, `SIDH ${options.operation} failed`);
        if (isExpiredSessionReply(response.status, message)) {
          await sessionStore.clear();
        }
        throw classifyError(response.status, payload, message, options.operation);
      }

      return {
        headers: response.headers,
        payload,
        status: response.status,
      };
    } catch (error) {
      if (error instanceof SidhConnectorError) {
        throw error;
      }

      await logTransaction({
        attemptId: options.attemptId,
        endpoint: options.path,
        operation: options.operation,
        requestHeaders,
        requestPayload: serializedBody.requestPayload,
        responseHeaders: {},
        responsePayload: { message: error instanceof Error ? error.message : "Unknown network error" },
        responseStatus: null,
        success: false,
        syncJobId: options.syncJobId,
      });

      throw toNoAnswerError(error, options.operation, timeoutMs);
    }
  }

  async function requestBinary(options: RequestOptions): Promise<{ headers: Headers; payload: ArrayBuffer; status: number }> {
    const url = new URL(options.path, credentials.baseUrl).toString();
    const serializedBody = serializeRequestBody(options.body);
    const requestHeaders = {
      Accept: "application/pdf,application/octet-stream,application/json",
      ...buildAuthHeaders(options.session),
      ...(serializedBody.contentType ? { "Content-Type": serializedBody.contentType } : {}),
      ...(options.headers ?? {}),
    };

    try {
      const response = await fetchImpl(url, {
        body: serializedBody.payload,
        headers: requestHeaders,
        method: options.headers?.["x-http-method"] ?? (options.body ? "POST" : "GET"),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      const responseHeaders = Object.fromEntries(response.headers.entries());
      const contentType = response.headers.get("content-type");
      const payload = await response.arrayBuffer();
      const responsePayload = response.ok
        ? { byteLength: payload.byteLength, contentType }
        : parseResponsePayload(Buffer.from(payload).toString("utf8"), contentType);

      await logTransaction({
        attemptId: options.attemptId,
        endpoint: options.path,
        operation: options.operation,
        requestHeaders,
        requestPayload: serializedBody.requestPayload,
        responseHeaders,
        responsePayload,
        responseStatus: response.status,
        success: response.ok,
        syncJobId: options.syncJobId,
      });

      if (!response.ok) {
        const message = extractErrorMessage(responsePayload, `SIDH ${options.operation} failed`);
        if (isExpiredSessionReply(response.status, message)) {
          await sessionStore.clear();
        }
        throw classifyError(response.status, responsePayload, message, options.operation);
      }

      return {
        headers: response.headers,
        payload,
        status: response.status,
      };
    } catch (error) {
      if (error instanceof SidhConnectorError) {
        throw error;
      }

      await logTransaction({
        attemptId: options.attemptId,
        endpoint: options.path,
        operation: options.operation,
        requestHeaders,
        requestPayload: serializedBody.requestPayload,
        responseHeaders: {},
        responsePayload: { message: error instanceof Error ? error.message : "Unknown network error" },
        responseStatus: null,
        success: false,
        syncJobId: options.syncJobId,
      });

      throw toNoAnswerError(error, options.operation, requestTimeoutMs);
    }
  }

  async function bootstrapAuth(syncJobId: string, attemptId: string) {
    if (!credentials.username.trim() || !credentials.password.trim() || !credentials.tpId.trim()) {
      throw new SidhConnectorError({
        code: "SIDH_CONFIG_MISSING",
        manualReview: true,
        message: "SIDH credentials are not configured for the active environment",
      });
    }

    const apiSession = await fetchCsrfSession(syncJobId, attemptId, "csrf.fetch");
    const loginSession = await fetchCsrfSession(syncJobId, attemptId, "auth.csrf.fetch");

    const keyResponse = await requestJson({
      attemptId,
      operation: "keys.fetch",
      path: "/api/user/v1/getkey",
      session: loginSession,
      syncJobId,
    });
    const publicKey = extractJsonValue<string>(keyResponse.payload, ["publicKey", "public_key", "key"]);
    const secretKey = extractJsonValue<string>(keyResponse.payload, ["secretKey", "secret_key", "secret"]);

    if (!publicKey || !secretKey) {
      throw new SidhConnectorError({
        code: "SIDH_KEY_MISSING",
        manualReview: true,
        message: "SIDH key bootstrap did not return both public and secret keys",
      });
    }

    const loginResponse = await requestJson({
      attemptId,
      body: buildLoginPayload(credentials.username, encryptPassword(credentials.password, publicKey, secretKey), credentials.tpId),
      operation: "auth.login",
      path: "/api/user/v1/login",
      session: loginSession,
      syncJobId,
    });
    const accessToken = extractJsonValue<string>(loginResponse.payload, ["accessToken", "token", "authToken", "jwt"]);

    return {
      accessToken: accessToken?.trim() || null,
      cookie: apiSession.cookie,
      csrfToken: apiSession.csrfToken,
    } satisfies ConnectorSession;
  }

  async function ensureSession(syncJobId: string, attemptId: string, forceRefresh = false) {
    if (!forceRefresh) {
      const cached = await sessionStore.getCached();
      if (cached) {
        return cached;
      }
    }

    return sessionStore.refresh(() => bootstrapAuth(syncJobId, attemptId));
  }

  return {
    async registerCandidate(input: RegisterCandidateInput): Promise<RegisterCandidateResult> {
      const payload = normalizeCandidateRegistrationPayload(input.payload);

      const runRegistration = async (session: ConnectorSession) => {
        const response = await requestJson({
          attemptId: input.attemptId,
          body: payload,
          operation: "candidate.register",
          path: "/api/user/v1/register/Candidate/v1",
          session,
          syncJobId: input.syncJobId,
        });

        return {
          remoteCandidateId: extractRemoteCandidateId(response.payload),
          responseBody: response.payload,
          responseStatus: response.status,
        } satisfies RegisterCandidateResult;
      };

      const executeRegistration = async (forceRefresh = false) => {
        const session = await ensureSession(input.syncJobId, input.attemptId, forceRefresh);
        return runRegistration(session);
      };

      try {
        const result = await executeRegistration();
        if (!result.remoteCandidateId) {
          throw new SidhConnectorError({
            code: "SIDH_CANDIDATE_ID_MISSING",
            manualReview: true,
            message: "SIDH candidate registration succeeded but did not return a candidateId",
            responseBody: result.responseBody,
            status: result.responseStatus,
          });
        }
        return result;
      } catch (error) {
        if (error instanceof SidhConnectorError && error.code === "SIDH_CANDIDATE_ID_MISSING") {
          throw error;
        }

        if (isSessionError(error)) {
          await sessionStore.clear();
          const result = await executeRegistration(true);
          if (!result.remoteCandidateId) {
            throw new SidhConnectorError({
              code: "SIDH_CANDIDATE_ID_MISSING",
              manualReview: true,
              message: "SIDH candidate registration succeeded but did not return a candidateId",
              responseBody: result.responseBody,
              status: result.responseStatus,
            });
          }
          return result;
        }

        throw error;
      }
    },

    async createBatch(input: CreateBatchInput): Promise<CreateBatchResult> {
      const payload = normalizeBatchCreationPayload(input.payload);

      const runCreateBatch = async (session: ConnectorSession) => {
        const response = await requestJson({
          attemptId: input.attemptId,
          body: {
            ...payload,
            tpId: payload.tpId?.trim() || credentials.tpId,
          },
          operation: "batch.create",
          path: "/api/batch/v1/create",
          session,
          syncJobId: input.syncJobId,
        });

        return {
          remoteBatchId: extractRemoteBatchId(response.payload),
          responseBody: response.payload,
          responseStatus: response.status,
        } satisfies CreateBatchResult;
      };

      // SIDH said yes, so the batch is there, only its number is not known here.
      const missingBatchId = (result: CreateBatchResult) =>
        new SidhConnectorError({
          code: "SIDH_BATCH_ID_MISSING",
          manualReview: true,
          message: "SIDH batch create succeeded but did not return a batchId",
          operation: "batch.create",
          outcomeUnknown: true,
          responseBody: result.responseBody,
          status: result.responseStatus,
        });

      const executeCreateBatch = async (forceRefresh = false) => {
        const session = await ensureSession(input.syncJobId, input.attemptId, forceRefresh);
        return runCreateBatch(session);
      };

      try {
        const result = await executeCreateBatch();
        if (!result.remoteBatchId) {
          throw missingBatchId(result);
        }
        return result;
      } catch (error) {
        if (
          error instanceof SidhConnectorError &&
          error.code === "SIDH_BATCH_ID_MISSING"
        ) {
          throw error;
        }

        if (isSessionError(error)) {
          await sessionStore.clear();
          const result = await executeCreateBatch(true);
          if (!result.remoteBatchId) {
            throw missingBatchId(result);
          }
          return result;
        }

        throw error;
      }
    },

    async enrollCandidate(input: EnrollCandidateInput): Promise<EnrollCandidateResult> {
      const runEnrollment = async (session: ConnectorSession) => {
        const batchId = input.payload.batchId;
        const candidateIds = input.payload.candidateIds.map((candidateId) => candidateId.trim()).filter(Boolean);

        if (batchId === null || batchId === undefined || batchId === "") {
          throw new SidhConnectorError({
            code: "SIDH_BATCH_ID_MISSING",
            manualReview: true,
            message: "SIDH batch ID is required before enrolling candidates",
          });
        }

        if (candidateIds.length === 0) {
          throw new SidhConnectorError({
            code: "SIDH_CANDIDATE_IDS_MISSING",
            manualReview: true,
            message: "At least one SIDH candidate ID is required for enrollment",
          });
        }

        const response = await requestJson({
          attemptId: input.attemptId,
          body: {
            batchId,
            candidateIds,
          },
          isConfirmed: isEnrollmentConfirmed,
          operation: "batch.enroll_candidate",
          path: "/api/thirdparty/v1/enroll/Candidate",
          session,
          syncJobId: input.syncJobId,
          timeoutMs: longRequestTimeoutMs,
        });
        const failedMessage = extractFailedSidhPayloadMessage(response.payload);
        if (failedMessage) {
          throw classifyError(response.status || 502, response.payload, failedMessage, "batch.enroll_candidate");
        }
        if (!isEnrollmentConfirmed(response.payload)) {
          // Sending the same list again settles it: SIDH enrolls it, or says the batch already has learners.
          throw toUnconfirmedError(response, "SIDH_ENROLLMENT_UNCONFIRMED", "batch.enroll_candidate", "enrollment");
        }

        return {
          remoteEnrollmentId: extractRemoteEnrollmentId(response.payload),
          responseBody: response.payload,
          responseStatus: response.status,
        } satisfies EnrollCandidateResult;
      };

      const executeEnrollment = async (forceRefresh = false) => {
        const session = await ensureSession(input.syncJobId, input.attemptId, forceRefresh);
        return runEnrollment(session);
      };

      try {
        return await executeEnrollment();
      } catch (error) {
        if (isSessionError(error)) {
          await sessionStore.clear();
          return executeEnrollment(true);
        }

        throw error;
      }
    },

    async submitTrainingAndAssessment(input: SubmitTrainingAssessmentInput): Promise<SubmitTrainingAssessmentResult> {
      const payload = normalizeTrainingAssessmentPayload({
        ...input.payload,
        batchId: resolveSidhBatchId(input.payload.batchId) ?? input.payload.batchId,
      });

      const runSubmission = async (session: ConnectorSession) => {
        const response = await requestJson({
          attemptId: input.attemptId,
          body: payload,
          isConfirmed: isAssessmentConfirmed,
          operation: "batch.training_assessment_submit",
          path: "/v1/candidates/candidate/pushBatchEachCandidate",
          session,
          syncJobId: input.syncJobId,
          timeoutMs: longRequestTimeoutMs,
        });
        const failedMessage = extractFailedSidhPayloadMessage(response.payload);
        if (failedMessage) {
          throw classifyError(response.status || 502, response.payload, failedMessage, "batch.training_assessment_submit");
        }
        if (!isAssessmentConfirmed(response.payload)) {
          throw toUnconfirmedError(response, "SIDH_ASSESSMENT_UNCONFIRMED", "batch.training_assessment_submit", "assessment");
        }

        return {
          responseBody: response.payload,
          responseStatus: response.status,
        } satisfies SubmitTrainingAssessmentResult;
      };

      const executeSubmission = async (forceRefresh = false) => {
        const session = await ensureSession(input.syncJobId, input.attemptId, forceRefresh);
        return runSubmission(session);
      };

      try {
        return await executeSubmission();
      } catch (error) {
        if (isSessionError(error)) {
          await sessionStore.clear();
          return executeSubmission(true);
        }

        throw error;
      }
    },

    async generateCertificate(input: GenerateCertificateInput): Promise<GenerateCertificateResult> {
      const runGeneration = async (session: ConnectorSession) => {
        const response = await requestJson({
          attemptId: input.attemptId,
          body: input.payload,
          isConfirmed: (payload) => !isWebPage(payload),
          operation: "certificate.generate",
          path: "/api/v1/cert/certificate?for=trainingPartner",
          session,
          syncJobId: input.syncJobId,
        });
        const failedMessage = extractFailedSidhPayloadMessage(response.payload);
        if (failedMessage) {
          throw classifyError(response.status || 502, response.payload, failedMessage, "certificate.generate");
        }
        if (isWebPage(response.payload)) {
          throw toUnconfirmedError(response, "SIDH_CERTIFICATE_UNCONFIRMED", "certificate.generate", "certificate");
        }

        return {
          responseBody: response.payload,
          responseStatus: response.status,
        } satisfies GenerateCertificateResult;
      };

      const executeGeneration = async (forceRefresh = false) => {
        const session = await ensureSession(input.syncJobId, input.attemptId, forceRefresh);
        return runGeneration(session);
      };

      try {
        return await executeGeneration();
      } catch (error) {
        if (isSessionError(error)) {
          await sessionStore.clear();
          return executeGeneration(true);
        }

        throw error;
      }
    },

    async downloadCertificate(input: DownloadCertificateInput): Promise<DownloadCertificateResult> {
      const runDownload = async (session: ConnectorSession) => {
        const query = new URLSearchParams({
          batchId: String(input.payload.batchId),
          candidateId: input.payload.candidateId,
          type: input.payload.type ?? "externalcertificate",
        });
        const response = await requestBinary({
          attemptId: input.attemptId,
          operation: "certificate.download",
          path: `/api/v1/cert/uc/singledocdownload?${query.toString()}`,
          session,
          syncJobId: input.syncJobId,
        });
        const contentType = response.headers.get("content-type") ?? "";
        if (/json|html/i.test(contentType)) {
          const reply = parseResponsePayload(Buffer.from(response.payload).toString("utf8"), contentType);
          throw classifyError(502, reply, extractErrorMessage(reply, "SIDH did not return a certificate file"), "certificate.download");
        }

        return {
          contentType: response.headers.get("content-type"),
          fileName: extractFileName(response.headers.get("content-disposition")),
          responseBody: response.payload,
          responseStatus: response.status,
        } satisfies DownloadCertificateResult;
      };

      const executeDownload = async (forceRefresh = false) => {
        const session = await ensureSession(input.syncJobId, input.attemptId, forceRefresh);
        return runDownload(session);
      };

      try {
        return await executeDownload();
      } catch (error) {
        if (isSessionError(error)) {
          await sessionStore.clear();
          return executeDownload(true);
        }

        throw error;
      }
    },
  };
}