// @vitest-environment node
import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const mockGet = vi.fn();
const mockSet = vi.fn();
const mockDelete = vi.fn();

vi.mock("next/headers", () => ({
  cookies: vi.fn(() =>
    Promise.resolve({ get: mockGet, set: mockSet, delete: mockDelete })
  ),
}));

import {
  createSession,
  getSession,
  deleteSession,
  verifySession,
} from "@/lib/auth";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";

const JWT_SECRET = new TextEncoder().encode("development-secret-key");

async function makeToken(
  payload: object,
  options: { expired?: boolean } = {}
) {
  const exp = options.expired
    ? Math.floor(Date.now() / 1000) - 60
    : Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(exp)
    .setIssuedAt()
    .sign(JWT_SECRET);
}

function makeRequest(token?: string) {
  return new NextRequest("http://localhost/api/test", {
    headers: token ? { cookie: `auth-token=${token}` } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createSession", () => {
  it("sets an httpOnly cookie with the JWT token", async () => {
    await createSession("user-1", "user@example.com");

    expect(mockSet).toHaveBeenCalledOnce();
    const [name, , options] = mockSet.mock.calls[0];
    expect(name).toBe("auth-token");
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe("lax");
    expect(options.path).toBe("/");
  });

  it("sets cookie expiry ~7 days in the future", async () => {
    const before = Date.now();
    await createSession("user-1", "user@example.com");
    const after = Date.now();

    const [, , options] = mockSet.mock.calls[0];
    const expires: Date = options.expires;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

    expect(expires.getTime()).toBeGreaterThanOrEqual(before + sevenDaysMs - 1000);
    expect(expires.getTime()).toBeLessThanOrEqual(after + sevenDaysMs + 1000);
  });

  it("stores a verifiable JWT containing userId and email", async () => {
    await createSession("user-42", "test@example.com");

    const [, token] = mockSet.mock.calls[0];
    const { jwtVerify } = await import("jose");
    const { payload } = await jwtVerify(token, JWT_SECRET);

    expect(payload.userId).toBe("user-42");
    expect(payload.email).toBe("test@example.com");
  });
});

describe("getSession", () => {
  it("returns null when no cookie is present", async () => {
    mockGet.mockReturnValue(undefined);
    expect(await getSession()).toBeNull();
  });

  it("returns the session payload for a valid token", async () => {
    const token = await makeToken({
      userId: "user-1",
      email: "user@example.com",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    mockGet.mockReturnValue({ value: token });

    const session = await getSession();

    expect(session).not.toBeNull();
    expect(session?.userId).toBe("user-1");
    expect(session?.email).toBe("user@example.com");
  });

  it("returns null for an expired token", async () => {
    const token = await makeToken(
      { userId: "user-1", email: "user@example.com" },
      { expired: true }
    );
    mockGet.mockReturnValue({ value: token });

    expect(await getSession()).toBeNull();
  });

  it("returns null for a tampered token", async () => {
    const token = await makeToken({ userId: "user-1", email: "a@b.com" });
    mockGet.mockReturnValue({ value: token + "tampered" });

    expect(await getSession()).toBeNull();
  });
});

describe("deleteSession", () => {
  it("deletes the auth-token cookie", async () => {
    await deleteSession();

    expect(mockDelete).toHaveBeenCalledOnce();
    expect(mockDelete).toHaveBeenCalledWith("auth-token");
  });
});

describe("verifySession", () => {
  it("returns null when the request has no auth cookie", async () => {
    expect(await verifySession(makeRequest())).toBeNull();
  });

  it("returns the session payload for a valid token in the request", async () => {
    const token = await makeToken({
      userId: "user-99",
      email: "req@example.com",
      expiresAt: new Date(),
    });

    const session = await verifySession(makeRequest(token));

    expect(session).not.toBeNull();
    expect(session?.userId).toBe("user-99");
    expect(session?.email).toBe("req@example.com");
  });

  it("returns null for an expired token in the request", async () => {
    const token = await makeToken(
      { userId: "user-1", email: "user@example.com" },
      { expired: true }
    );

    expect(await verifySession(makeRequest(token))).toBeNull();
  });

  it("returns null for a malformed token in the request", async () => {
    expect(await verifySession(makeRequest("not.a.jwt"))).toBeNull();
  });
});
