/**
 * A stand-in for the NSDC_SIDH portal, for tests on this machine only. It keeps its own record of
 * learners, batches, enrollments and assessments, so a test can compare what the app believes with
 * what "SIDH" really holds. Replies copy the ones the real portal has sent (seen in the request log).
 *
 *   PORT=4599 npx tsx scripts/fake-sidh-server.ts
 *
 * POST /__control sets how the next calls behave, GET /__state returns everything it holds,
 * POST /__reset clears it.
 */
import { generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

/**
 * ok           answer normally
 * done-502     do the work, but the gateway answers "502 Bad Gateway" (seen on 9 live batches)
 * fail-502     do nothing and answer 502
 * done-hang    do the work, but never answer (the caller gives up)
 * odd-200      do nothing and answer a maintenance page with status 200
 * done-odd-200 do the work, but answer that maintenance page
 * refuse       answer 400 with `message`
 * refuse-406   answer 406 with `message`: SIDH's status for a cancelled batch
 * error-500    answer 500 with `message`
 * csrf-403     answer 403 "Unauthorized : csrf" until the caller signs in again
 */
type Mode = "ok" | "done-502" | "fail-502" | "done-hang" | "odd-200" | "done-odd-200" | "refuse" | "refuse-406" | "error-500" | "csrf-403";
type Behaviour = { delayMs?: number; message?: string; mode: Mode; times?: number };
type Operation = "register" | "create" | "enroll" | "assess" | "certificate";

type SidhBatch = {
  assessed: Record<string, { attendance: number; result: string; score: number; status: string }>;
  assessmentMode: string;
  batchId: number;
  courseId: string;
  enrolled: string[];
  name: string;
  size: number;
  stage: "enrollment" | "placement";
};

const port = Number(process.env.PORT ?? 4599);
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { format: "pem", type: "spki" }, privateKeyEncoding: { format: "pem", type: "pkcs8" } });

let nextCandidate = 90_000_001;
let nextBatch = 5_000_001;
let token = 1;
let courseModes: Record<string, string> = {};
let learners = new Map<string, { id: string; name: string; phone: string }>();
let batches = new Map<number, SidhBatch>();
let behaviours: Partial<Record<Operation, Behaviour[]>> = {};
let calls: Record<string, number> = {};

function reset() {
  courseModes = {};
  learners = new Map();
  batches = new Map();
  behaviours = {};
  calls = {};
}

function takeBehaviour(operation: Operation): Behaviour {
  const queue = behaviours[operation] ?? [];
  const current = queue[0];
  if (!current) {
    return { mode: "ok" };
  }
  if (current.times !== undefined) {
    current.times -= 1;
    if (current.times <= 0) {
      queue.shift();
    }
  }
  return current;
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, never>) : ({} as Record<string, never>);
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

const badGateway = "<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n</body>\r\n</html>";

/** Runs one operation under the behaviour set for it. `work` returns the reply SIDH would give. */
async function perform(operation: Operation, response: ServerResponse, authorization: string, work: () => { body: unknown; status: number }) {
  calls[operation] = (calls[operation] ?? 0) + 1;
  const behaviour = takeBehaviour(operation);

  if (behaviour.mode === "csrf-403") {
    if (authorization !== `token-${token}`) {
      const reply = work();
      return json(response, reply.status, reply.body);
    }
    return json(response, 403, "Unauthorized : csrf");
  }
  if (behaviour.mode === "refuse" || behaviour.mode === "refuse-406") {
    return json(response, behaviour.mode === "refuse" ? 400 : 406, behaviour.message ?? "Refused");
  }
  const maintenancePage = () => {
    response.writeHead(200, { "content-type": "text/html" });
    return response.end("<html><body>We are under maintenance</body></html>");
  };
  if (behaviour.mode === "odd-200") {
    return maintenancePage();
  }
  if (behaviour.mode === "error-500") {
    return json(response, 500, { message: behaviour.message ?? "Internal Server Error" });
  }
  if (behaviour.mode === "fail-502") {
    response.writeHead(502, { "content-type": "text/html" });
    return response.end(badGateway);
  }

  const reply = work();
  if (behaviour.delayMs) {
    await delay(behaviour.delayMs);
  }
  if (behaviour.mode === "done-502") {
    response.writeHead(502, { "content-type": "text/html" });
    return response.end(badGateway);
  }
  if (behaviour.mode === "done-odd-200") {
    return maintenancePage();
  }
  if (behaviour.mode === "done-hang") {
    return undefined;
  }
  return json(response, reply.status, reply.body);
}

function register(body: { ContactDetails: { Phone: string }; PersonalDetails: { DOB: string; FirstName: string } }) {
  // SIDH matches a person on their details, not on the phone alone: a second registration of the
  // same person returns the ID they already have.
  const key = `${body.PersonalDetails.FirstName}|${body.PersonalDetails.DOB}`.toLowerCase();
  const existing = learners.get(key);
  if (existing) {
    return { body: { message: `User Already Exist - ${existing.id}` }, status: 409 };
  }
  const id = `CAN_${nextCandidate++}`;
  learners.set(key, { id, name: body.PersonalDetails.FirstName, phone: body.ContactDetails.Phone });
  return { body: { candidateId: id, message: "Candidate registered" }, status: 201 };
}

function createBatch(body: { assessmentMode?: string; batchName: string; batchStartDate: string; courseId: string; size: number }) {
  const expected = courseModes[body.courseId] ?? "Self";
  if (body.assessmentMode !== expected) {
    return { body: { message: "Assessment Mode should not be modified while batch creating or updating" }, status: 500 };
  }
  if (Date.now() - Date.parse(body.batchStartDate) > 30 * 86_400_000) {
    return { body: { message: "The selected batch start date cannot be more than 30 days in the past" }, status: 412 };
  }
  const batchId = nextBatch++;
  batches.set(batchId, { assessed: {}, assessmentMode: expected, batchId, courseId: body.courseId, enrolled: [], name: body.batchName, size: body.size, stage: "enrollment" });
  return { body: { batchId, batchName: body.batchName, infoMsgForSTT: "", Message: "Created" }, status: 201 };
}

function enroll(body: { batchId: number | string; candidateIds: string[] }) {
  const batch = batches.get(Number(body.batchId));
  if (!batch) {
    return { body: "Batch does not exist", status: 400 };
  }
  if (batch.enrolled.length > 0) {
    return { body: "Batch already has candidates, cannot enroll more", status: 400 };
  }
  const known = new Set([...learners.values()].map((learner) => learner.id));
  const unknown = body.candidateIds.find((id) => !known.has(id));
  if (unknown) {
    return { body: `Candidate ${unknown} does not exist`, status: 400 };
  }
  const unique = [...new Set(body.candidateIds)];
  if (unique.length !== batch.size) {
    return { body: `The number of candidates (${unique.length}) is not equal to the batch size (${batch.size})`, status: 400 };
  }
  batch.enrolled = unique;
  return { body: "Candidates Enrolled Successfully", status: 200 };
}

type AssessmentBody = {
  batchId: number | string;
  candidates: Array<{ assessmentDetails: { assessmentPercentage: number; assessmentStatus: string }; candidateID: string; trainingDetails: { attendance: number; trainingStatus: string } }>;
};

function assess(body: AssessmentBody) {
  const batch = batches.get(Number(body.batchId));
  if (!batch) {
    return { body: { message: "Batch does not exist" }, status: 400 };
  }
  if (batch.stage === "placement") {
    return { body: { message: "Not able to enroll and update assessment details as batch is on stage - placement" }, status: 500 };
  }
  if (body.candidates.some((candidate) => !["Completed", "Dropout"].includes(candidate.trainingDetails.trainingStatus))) {
    return { body: { message: "Training Status must be either Completed or Dropout" }, status: 500 };
  }
  for (const candidate of body.candidates) {
    if (batch.enrolled.includes(candidate.candidateID)) {
      batch.assessed[candidate.candidateID] = {
        attendance: candidate.trainingDetails.attendance,
        result: candidate.assessmentDetails.assessmentStatus,
        score: candidate.assessmentDetails.assessmentPercentage,
        status: candidate.trainingDetails.trainingStatus,
      };
    }
  }
  // The first accepted submission closes assessment for the whole batch.
  batch.stage = "placement";
  return { body: { message: "Updated batch with candidate in candidate collection" }, status: 200 };
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const authorization = String(request.headers.authorization ?? "");
  try {
    if (url.pathname === "/__state") {
      return json(response, 200, { batches: [...batches.values()], calls, learners: [...learners.values()] });
    }
    if (url.pathname === "/__reset") {
      reset();
      return json(response, 200, { ok: true });
    }
    if (url.pathname === "/__control") {
      const body = (await readBody(request)) as unknown as { behaviours?: typeof behaviours; courseModes?: typeof courseModes; learners?: Array<{ id: string; name: string; phone: string }> };
      if (body.behaviours) behaviours = body.behaviours;
      if (body.courseModes) courseModes = { ...courseModes, ...body.courseModes };
      for (const learner of body.learners ?? []) learners.set(`preset|${learner.id}`, learner);
      return json(response, 200, { ok: true });
    }

    if (url.pathname === "/api/user/v1") {
      return json(response, 200, {}, { "set-cookie": "sid=fake; Path=/", "x-csrf-token": `csrf-${Date.now()}` });
    }
    if (url.pathname === "/api/user/v1/getkey") {
      return json(response, 200, { publicKey, secretKey: "fake-secret" });
    }
    if (url.pathname === "/api/user/v1/login") {
      await readBody(request);
      calls.login = (calls.login ?? 0) + 1;
      token += 1;
      return json(response, 200, { accessToken: `token-${token}` });
    }
    if (url.pathname === "/api/user/v1/register/Candidate/v1") {
      const body = await readBody(request);
      return await perform("register", response, authorization, () => register(body as never));
    }
    if (url.pathname === "/api/batch/v1/create") {
      const body = await readBody(request);
      return await perform("create", response, authorization, () => createBatch(body as never));
    }
    if (url.pathname === "/api/thirdparty/v1/enroll/Candidate") {
      const body = await readBody(request);
      return await perform("enroll", response, authorization, () => enroll(body as never));
    }
    if (url.pathname === "/v1/candidates/candidate/pushBatchEachCandidate") {
      const body = await readBody(request);
      return await perform("assess", response, authorization, () => assess(body as never));
    }
    if (url.pathname === "/api/v1/cert/certificate") {
      await readBody(request);
      return json(response, 200, { message: "Certificate generated", status: "success" });
    }
    if (url.pathname === "/api/v1/cert/uc/singledocdownload") {
      calls.certificate = (calls.certificate ?? 0) + 1;
      const behaviour = takeBehaviour("certificate");
      await delay(behaviour.delayMs ?? 150);
      if (behaviour.mode !== "ok") {
        return json(response, 404, { data: null, message: "Data not found", status: "failure", statusCode: 404 });
      }
      response.writeHead(200, { "content-type": "application/pdf" });
      // About the size of a real certificate.
      return response.end(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(1_200_000, url.searchParams.get("candidateId") ?? "x")]));
    }
    return json(response, 404, { message: `No such path ${url.pathname}` });
  } catch (error) {
    return json(response, 500, { message: error instanceof Error ? error.message : "Fake SIDH failed" });
  }
});

server.requestTimeout = 0;
server.listen(port, "127.0.0.1", () => console.log(`fake SIDH on http://127.0.0.1:${port}`));
