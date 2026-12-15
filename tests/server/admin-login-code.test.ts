import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as verifyOtp } from "@/app/api/v1/auth/login/verify-otp/route";

const mocks = vi.hoisted(() => ({
  initiateAdminLoginOtp: vi.fn(),
  sessionCreate: vi.fn(),
  userFindOne: vi.fn(),
  verifyAdminLoginOtp: vi.fn(),
  verifyPassword: vi.fn(),
}));

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrapData: vi.fn() }));
vi.mock("@/lib/server/auth-session", () => ({ getSessionExpiresAt: () => new Date(Date.now() + 60_000) }));
vi.mock("@/lib/server/services/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/server/models/session", () => ({ SessionModel: { create: mocks.sessionCreate } }));
vi.mock("@/lib/server/models/user", () => ({ UserModel: { findOne: mocks.userFindOne } }));
vi.mock("@/lib/server/services/login-otp", () => ({
  initiateAdminLoginOtp: mocks.initiateAdminLoginOtp,
  verifyAdminLoginOtp: mocks.verifyAdminLoginOtp,
}));
vi.mock("@/lib/server/auth", () => ({
  ACCESS_TOKEN_COOKIE: "token",
  getTokenFromRequest: vi.fn(),
  setAuthCookie: (response: Response, token: string) => response.headers.append("set-cookie", `token=${token}`),
  signAccessToken: async () => "signed-token",
  verifyAccessToken: vi.fn(),
  verifyPassword: mocks.verifyPassword,
}));

function account(roles: string[]) {
  return {
    centerIds: [],
    email: "person@example.com",
    name: "Person",
    passwordHash: "hash",
    roles,
    save: vi.fn(),
    status: "active",
    userId: "usr_test",
  };
}

async function post(handler: (request: Request) => Promise<Response>, body: Record<string, unknown>) {
  const response = await handler(
    new Request("http://localhost/api/v1/auth/login", {
      body: JSON.stringify({ email: "person@example.com", ...body }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
  );

  return { body: await response.json(), cookie: response.headers.get("set-cookie"), status: response.status };
}

describe("admin login code", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.initiateAdminLoginOtp.mockResolvedValue({
      challengeId: "lch_1",
      maskedEmail: "p*****@example.com",
      message: "A verification code has been sent to your registered email address.",
    });
  });

  it.each([
    ["the admin page", ["platform_admin"], "admin"],
    ["a request without a portal", ["platform_admin"], undefined],
    ["a request with an unknown portal", ["platform_admin"], "something-else"],
    ["the partner page, for an admin who is also a partner", ["center_manager", "platform_admin"], "training_partner"],
  ])("asks an admin for the code from %s", async (_name, roles, portal) => {
    mocks.userFindOne.mockResolvedValue(account(roles));

    const result = await post(login, { password: "right", portal });

    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({ challengeId: "lch_1", maskedEmail: "p*****@example.com", requiresOtp: true });
    expect(result.cookie).toBeNull();
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it("does not let an admin in through the partner page", async () => {
    mocks.userFindOne.mockResolvedValue(account(["platform_admin"]));

    const result = await post(login, { password: "right", portal: "training_partner" });

    expect(result).toMatchObject({ body: { errorCode: "PORTAL_ACCESS_DENIED" }, cookie: null, status: 403 });
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it("sends no code when the password is wrong", async () => {
    mocks.userFindOne.mockResolvedValue(account(["platform_admin"]));
    mocks.verifyPassword.mockResolvedValue(false);

    expect((await post(login, { password: "wrong" })).status).toBe(401);
    expect(mocks.initiateAdminLoginOtp).not.toHaveBeenCalled();
  });

  it.each([["training_partner"], [undefined]])("signs a partner in without a code (portal: %s)", async (portal) => {
    mocks.userFindOne.mockResolvedValue(account(["center_manager"]));

    const result = await post(login, { password: "right", portal });

    expect(result.body.data).toMatchObject({ accessToken: "signed-token", redirectPath: "/training-partner/dashboard" });
    expect(result.cookie).toContain("token=signed-token");
    expect(mocks.initiateAdminLoginOtp).not.toHaveBeenCalled();
  });

  it.each([
    [["platform_admin"], "admin"],
    [["center_manager", "platform_admin"], "training_partner"],
  ])("signs %s in once the code is right", async (roles, portal) => {
    mocks.verifyAdminLoginOtp.mockResolvedValue(account(roles));

    const result = await post(verifyOtp, { challengeId: "lch_1", otp: "123456", portal });

    expect(result.status).toBe(200);
    expect(result.cookie).toContain("token=signed-token");
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(1);
  });

  it("gives no session when the code is wrong", async () => {
    mocks.verifyAdminLoginOtp.mockRejectedValue(new Error("wrong code"));

    const result = await post(verifyOtp, { challengeId: "lch_1", otp: "000000", portal: "admin" });

    expect(result.status).not.toBe(200);
    expect(result.cookie).toBeNull();
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });
});
