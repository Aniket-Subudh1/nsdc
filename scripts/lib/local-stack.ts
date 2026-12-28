/** Shared by the local test scripts. Everything here refuses to work with anything but this machine. */
import { setTimeout as delay } from "node:timers/promises";

import mongoose from "mongoose";

import { hashPassword } from "@/lib/server/auth";
import { ensureBootstrapData } from "@/lib/server/bootstrap";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CandidateModel } from "@/lib/server/models/candidate";
import { CourseModel } from "@/lib/server/models/course";
import { ProgramModel } from "@/lib/server/models/program";
import { SchemeModel } from "@/lib/server/models/scheme";
import { SectorModel } from "@/lib/server/models/sector";
import { SyncJobModel } from "@/lib/server/models/sync-job";
import { TrainingCenterModel } from "@/lib/server/models/training-center";
import { UserModel } from "@/lib/server/models/user";

export const baseUrl = process.env.BASE_URL ?? "";
export const sidhUrl = process.env.SIDH_URL ?? "";
export const databaseUrl = process.env.DATABASE_URL ?? "";
const email = "loadtest-user@example.invalid";
const password = "LoadTest-Only-1234";
let cookie = "";

export const option = (name: string, fallback = "") => process.argv.find((value) => value.startsWith(`--${name}=`))?.split("=").slice(1).join("=") ?? fallback;
export const authHeaders = () => ({ cookie });

function assertLocal(label: string, value: string) {
  const host = value ? new URL(value).hostname : "";
  if (!["127.0.0.1", "localhost"].includes(host)) {
    throw new Error(`Refusing to run: ${label} must be on this machine, got "${host || "nothing"}"`);
  }
}

export class ApiCallError extends Error {
  constructor(readonly status: number, readonly errorCode: string, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { cookie, ...(typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  const payload = JSON.parse(await response.text()) as { data: T; errorCode?: string; errors?: Array<{ message: string }>; message: string; success: boolean };
  if (!response.ok || !payload.success) {
    const details = (payload.errors ?? []).slice(0, 3).map((error) => error.message).join("; ");
    throw new ApiCallError(response.status, payload.errorCode ?? "", `${init.method ?? "GET"} ${path.split("?")[0]} -> ${response.status} ${payload.errorCode ?? ""} ${payload.message} ${details}`);
  }
  return payload.data;
}

export const post = <T>(path: string, body: unknown = {}) => api<T>(path, { body: JSON.stringify(body), method: "POST" });

export async function control(body: unknown) {
  await fetch(`${sidhUrl}/__control`, { body: JSON.stringify(body), method: "POST" });
}

export type SidhState = {
  batches: Array<{ assessed: Record<string, { attendance: number; result: string; score: number; status: string }>; batchId: number; enrolled: string[]; name: string; size: number; stage: string }>;
  calls: Record<string, number>;
  learners: Array<{ id: string; phone: string }>;
};
export const sidhState = async () => (await (await fetch(`${sidhUrl}/__state`)).json()) as SidhState;

export async function until<T>(label: string, limitMs: number, check: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result !== null) return result;
    await delay(300);
  }
  throw new Error(`${label} did not finish in ${Math.round(limitMs / 1000)}s`);
}

export const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Wipes the test database and fills in one center, course, scheme and user, then signs in. */
export async function prepareStack() {
  assertLocal("DATABASE_URL", databaseUrl);
  assertLocal("BASE_URL", baseUrl);
  assertLocal("SIDH_URL", sidhUrl);
  if (!/\/nsdc_loadtest(\?|$)/.test(databaseUrl)) {
    throw new Error("Refusing to run: the database must be named nsdc_loadtest, because it is wiped first");
  }
  const health = (await (await fetch(`${baseUrl}/api/v1/health`)).json()) as { data: { sidhBaseUrl: string } };
  assertLocal("the website's SIDH address", health.data.sidhBaseUrl);

  await mongoose.connect(databaseUrl);
  await fetch(`${sidhUrl}/__reset`, { method: "POST" });
  // Empty the collections but keep them, so the running website's indexes stay in place.
  for (const collection of await mongoose.connection.db!.collections()) {
    await collection.deleteMany({});
  }
  // Wait for the rules the database itself enforces; on a new database they are still being built.
  await Promise.all([BatchCandidateModel, BatchSyncStateModel, CandidateModel, SyncJobModel].map((model) => model.init()));
  await ensureBootstrapData();
  await SectorModel.create({ code: "AGR", name: "Agriculture", sectorId: "sec_lt", status: "active" });
  await ProgramModel.create({ assessmentMode: "Self", code: "MLP", name: "NSDC Market led programme", programId: "prg_lt", skillingCategoryId: 1, skillingCategoryName: "NSDC Market led programme", skillingCategoryScheme: "Fee Based", status: "active" });
  await SchemeModel.create({ assessmentMode: "Self", code: "FEE", name: "Fee Based", schemeId: "sch_lt", sidhSchemeId: "Scheme_2", sidhSchemeReferenceId: "Scheme_2", sidhSchemeType: "feeBased", status: "active", syncEnabled: true });
  await CourseModel.create({
    approvalStatus: "approved", associatedQpOrJobRole: "Rice Farmer", courseId: "cor_lt", courseName: "Certificate in Modern Rice Farming", internalCourseCode: "LT-1", jobRoleMappingType: "JOB_ROLE", minimumAge: 15, nsqfLevel: "3",
    price: 0, programIds: ["prg_lt"], qpCode: "AGR/Q0001", schemeIds: ["sch_lt"], sectorId: "sec_lt", sidhCourseId: "FeeSchCor_1", status: "active", trainingHours: 12, trainingPerDayHours: 6, validityEndDate: new Date("2030-12-31"), validityStartDate: new Date("2020-01-01"),
  });
  for (const [centerId, centerName] of [["tc_lt", "Load Test Center"], ["tc_other", "Other Center"]]) {
    await TrainingCenterModel.create({ centerCode: centerId, centerId, centerName, district: "KHORDHA", programIds: ["prg_lt"], sidhTcId: `TC_${centerId}`, state: "ODISHA", status: "active", verifiedForSidh: true });
  }
  const passwordHash = await hashPassword(password);
  await UserModel.create({ centerIds: [], email: "worker@example.invalid", mustChangePassword: false, name: "Worker", passwordHash, roles: ["platform_admin"], status: "active", userId: "usr_worker" });
  await UserModel.create({ centerIds: ["tc_lt"], email, mustChangePassword: false, name: "Load Test", passwordHash, roles: ["training_partner_admin"], status: "active", userId: "usr_lt" });

  const login = await fetch(`${baseUrl}/api/v1/auth/login`, { body: JSON.stringify({ email, password, portal: "training_partner" }), headers: { "content-type": "application/json" }, method: "POST" });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  if (!login.ok || !cookie) throw new Error(`Login failed: ${await login.text()}`);
}

export const LEARNER_HEADERS = ["Name Prefix", "Full Name", "Gender", "DOB", "Father's Name", "Guardian Name", "Email", "Phone", "Country Code", "State", "District", "Program", "Center Name", "Sector (reference only)", "Course (reference only)"];
const letters = (value: number) => String(value).replace(/\d/g, (digit) => "ABCDEFGHIJ"[Number(digit)]!);

export function learnerRow(index: number, overrides: Record<string, string> = {}) {
  const row: Record<string, string> = { "Center Name": "Load Test Center", "Country Code": "91", DOB: "10/06/2000", District: "KHORDHA", "Father's Name": "Father Name", "Full Name": `Learner ${letters(index)}`, Gender: "Male", "Name Prefix": "Mr", Phone: String(9_100_000_000 + index), Program: "Farmer", State: "ODISHA", ...overrides };
  return LEARNER_HEADERS.map((header) => row[header] ?? "");
}

export async function buildWorkbook(sheetName: string, rows: unknown[][]) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export function upload(buffer: Buffer | ArrayBuffer, name: string, extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(buffer as ArrayBuffer)], name));
  for (const [key, value] of Object.entries(extra)) form.set(key, value);
  return form;
}

/** Downloads an enrollment workbook and marks learners "Yes". */
export async function markedEnrollmentWorkbook(path: string, pick: (candidateId: string) => boolean = () => true) {
  const response = await fetch(`${baseUrl}${path}`, { headers: { cookie } });
  if (!response.ok) throw new Error(`Template failed: ${await response.text()}`);
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.arrayBuffer());
  const sheet = workbook.getWorksheet("Learners")!;
  for (let row = 2; row <= sheet.rowCount; row += 1) {
    if (pick(String(sheet.getCell(row, 2).value ?? ""))) sheet.getCell(row, 1).value = "Yes";
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export type BatchView = {
  batchCode: string;
  batchId: string;
  candidateCount: number;
  candidates: Array<{ candidateId: string; candidateName: string; enrollmentStatus: string; lastEnrollmentFailureMessage: string | null; sidhCandidateId: string }>;
  sidhBatchId: string | null;
  status: string;
  syncState: Record<"batchSync" | "enrollmentSync", { lastFailureCode: string | null; lastFailureMessage: string | null; remoteStatus: string | null; status: string }>;
};

let batchNumber = 0;
export function createBatch(size: number, overrides: Record<string, unknown> = {}) {
  batchNumber += 1;
  return post<BatchView>("/api/v1/batches", { assessmentDate: day(-1), assessmentMode: "Self", batchCode: `LT-${batchNumber}`, batchName: `Test batch ${batchNumber}`, batchSize: size, centerId: "tc_lt", courseId: "cor_lt", endDate: day(-2), fee: 0, schemeId: "sch_lt", startDate: day(-3), status: "ready", ...overrides });
}
export const readBatch = (batchId: string) => api<BatchView>(`/api/v1/batches/${batchId}`);

export function assessmentFor(candidate: { sidhCandidateId: string }, index = 0, overrides: { attendance?: number; result?: string; status?: string } = {}) {
  return {
    assessmentDetails: { assessmentAgency: "Self", assessmentDataUploadedOn: day(0), assessmentPercentage: 60 + (index % 40), assessmentStatus: overrides.result ?? "Pass", assessorID: "AR1", assessorName: "Assessor", grade: "A" },
    candidateID: candidate.sidhCandidateId,
    certificationDetails: { certificationDate: day(0), certificationName: "Certificate in Modern Rice Farming", certifyingAgency: "Self", isCertified: overrides.result !== "Fail" },
    trainingDetails: { attendance: overrides.attendance ?? 75 + (index % 25), trainingStatus: overrides.status ?? "Completed" },
  };
}
