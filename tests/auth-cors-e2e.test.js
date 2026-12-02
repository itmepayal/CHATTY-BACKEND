import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";

test("Full Auth & CORS E2E: OPTIONS preflight, valid login, invalid login, refresh token, and auth check", async (t) => {
  const env = await setupTestEnvironment({ port: 8080 }).catch(() =>
    setupTestEnvironment(),
  );

  t.after(async () => {
    await teardownTestEnvironment(env);
  });

  const { alice } = await createAndLoginUsers(env.app, env.port);
  const origin = "http://localhost:5173";

  await t.test("1. OPTIONS preflight /api/v1/auth/login succeeds with 204 and exact single CORS headers", async () => {
    const res = await request(env.app)
      .options("/api/v1/auth/login")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "POST")
      .set(
        "Access-Control-Request-Headers",
        "content-type,authorization,accept,x-requested-with,x-device-id,x-client-platform",
      );

    assert.equal(res.status, 204);
    assert.equal(res.headers["access-control-allow-origin"], origin);
    assert.equal(res.headers["access-control-allow-credentials"], "true");
    assert.equal(Array.isArray(res.headers["access-control-allow-origin"]), false);
    assert.match(res.headers["access-control-allow-headers"] || "", /x-device-id/i);
    assert.match(res.headers["access-control-allow-headers"] || "", /x-client-platform/i);
    assert.match(res.headers["access-control-allow-headers"] || "", /x-requested-with/i);
    assert.match(res.headers["access-control-allow-headers"] || "", /accept/i);
  });

  await t.test("2. Valid POST /api/v1/auth/login returns tokens, HttpOnly cookies, and CORS headers", async () => {
    const res = await request(env.app)
      .post("/api/v1/auth/login")
      .set("Origin", origin)
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .set("X-Device-Id", "web-device-uuid-12345678")
      .set("X-Client-Platform", "web")
      .send({
        email: "alice@test.com",
        password: TEST_PASSWORD,
      });

    assert.equal(res.status, 200);
    assert.equal(res.headers["access-control-allow-origin"], origin);
    assert.equal(res.headers["access-control-allow-credentials"], "true");
    const accessToken = res.body?.data?.token?.accessToken;
    const refreshToken = res.body?.data?.token?.refreshToken;
    assert.ok(accessToken, "Access token returned");
    assert.ok(refreshToken, "Refresh token returned");
    const setCookieHeader = (res.headers["set-cookie"] || []).join("; ");
    assert.match(setCookieHeader, /accessToken=/);
    assert.match(setCookieHeader, /refreshToken=/);
    assert.match(setCookieHeader, /HttpOnly/i);

    const checkRes = await request(env.app)
      .get("/api/v1/auth/check")
      .set("Origin", origin)
      .set("Authorization", `Bearer ${accessToken}`)
      .set("X-Device-Id", "web-device-uuid-12345678")
      .set("X-Client-Platform", "web");

    assert.equal(checkRes.status, 200);
    assert.equal(checkRes.headers["access-control-allow-origin"], origin);
    assert.equal(checkRes.headers["access-control-allow-credentials"], "true");

    const refreshRes = await request(env.app)
      .post("/api/v1/auth/refresh")
      .set("Origin", origin)
      .set("X-Refresh-Token", refreshToken)
      .set("X-Device-Id", "web-device-uuid-12345678")
      .set("X-Client-Platform", "web")
      .send({});

    assert.equal(refreshRes.status, 200);
    assert.equal(refreshRes.headers["access-control-allow-origin"], origin);
    assert.equal(refreshRes.headers["access-control-allow-credentials"], "true");
    assert.ok(
      refreshRes.body?.data?.token?.accessToken,
      "Rotated access token returned",
    );
  });

  await t.test("3. Invalid POST /api/v1/auth/login returns 401 with valid CORS headers", async () => {
    const res = await request(env.app)
      .post("/api/v1/auth/login")
      .set("Origin", origin)
      .set("Content-Type", "application/json")
      .set("X-Device-Id", "web-device-uuid-12345678")
      .set("X-Client-Platform", "web")
      .send({
        email: "alice@test.com",
        password: "WrongPassword999!",
      });

    assert.equal(res.status, 401);
    assert.equal(res.headers["access-control-allow-origin"], origin);
    assert.equal(res.headers["access-control-allow-credentials"], "true");
    assert.equal(res.body?.success, false);
  });

  void alice;
});
