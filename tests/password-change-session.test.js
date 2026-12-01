import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import Session from "../src/modules/auth/models/session.model.js";
import User from "../src/modules/users/models/users.model.js";

describe("Password Change Session Preservation & Token Rotation", () => {
  let env;
  let user;
  let s1Tokens;
  let s2Tokens;
  let s1Id;
  let s2Id;

  before(async () => {
    env = await setupTestEnvironment();
    user = await User.create({
      fullName: "Password Change User",
      username: "pw_change_tester",
      email: "pwchange@test.com",
      password: "OldPassword123!",
      role: "user",
      loginAlerts: false,
      avatar: { public_id: "av1", url: "https://example.com/av1.png" },
    });

    const login1 = await request(env.app)
      .post("/api/v1/auth/login")
      .set("User-Agent", "Mozilla/5.0 (Linux) Chrome/120.0")
      .send({ email: user.email, password: "OldPassword123!" });
    assert.equal(login1.status, 200);
    s1Tokens = login1.body.data.token;

    const login2 = await request(env.app)
      .post("/api/v1/auth/login")
      .set("User-Agent", "Mozilla/5.0 (iPhone) Safari/604.1")
      .send({ email: user.email, password: "OldPassword123!" });
    assert.equal(login2.status, 200);
    s2Tokens = login2.body.data.token;

    const list1 = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${s1Tokens.accessToken}`);
    assert.equal(list1.status, 200);
    s1Id = String(list1.body.data.sessions.find((s) => s.current).id);
    s2Id = String(list1.body.data.sessions.find((s) => !s.current).id);
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  it("rotates current session tokens, revokes other sessions, invalidates old tokens, and keeps /auth/check & /auth/sessions working", async () => {
    const oldAccess1 = s1Tokens.accessToken;
    const oldRefresh1 = s1Tokens.refreshToken;

    const changeRes = await request(env.app)
      .patch("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${oldAccess1}`)
      .send({
        currentPassword: "OldPassword123!",
        newPassword: "NewPassword456!",
        confirmPassword: "NewPassword456!",
      });

    assert.equal(changeRes.status, 200);
    const newTokens = changeRes.body.data?.token;
    assert.ok(newTokens?.accessToken, "replacement accessToken must be returned");
    assert.ok(newTokens?.refreshToken, "replacement refreshToken must be returned");
    assert.notEqual(newTokens.accessToken, oldAccess1);
    assert.notEqual(newTokens.refreshToken, oldRefresh1);
    assert.ok(
      Array.isArray(changeRes.headers["set-cookie"]) &&
        changeRes.headers["set-cookie"].length >= 2,
      "updated auth cookies must be set",
    );

    // Current session preserved, other session revoked in DB
    const s1Doc = await Session.findById(s1Id).lean();
    const s2Doc = await Session.findById(s2Id).lean();
    assert.equal(s1Doc.revoked, false);
    assert.equal(s2Doc.revoked, true);

    // Old pre-change tokens (both session 1 and session 2) are permanently invalidated
    const oldAccessCheck = await request(env.app)
      .get("/api/v1/auth/check")
      .set("Authorization", `Bearer ${oldAccess1}`);
    assert.equal(oldAccessCheck.status, 401);

    const oldRefresh1Res = await request(env.app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: oldRefresh1 });
    assert.equal(oldRefresh1Res.status, 401);

    const oldAccess2Check = await request(env.app)
      .get("/api/v1/auth/check")
      .set("Authorization", `Bearer ${s2Tokens.accessToken}`);
    assert.equal(oldAccess2Check.status, 401);

    const oldRefresh2Res = await request(env.app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: s2Tokens.refreshToken });
    assert.equal(oldRefresh2Res.status, 401);

    // New access token works on both /auth/check (security status) and /auth/sessions
    const checkRes = await request(env.app)
      .get("/api/v1/auth/check")
      .set("Authorization", `Bearer ${newTokens.accessToken}`);
    assert.equal(checkRes.status, 200);

    const sessionsRes = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${newTokens.accessToken}`);
    assert.equal(sessionsRes.status, 200);
    assert.equal(sessionsRes.body.data.sessions.length, 1);
    assert.equal(sessionsRes.body.data.sessions[0].id, s1Id);
    assert.equal(sessionsRes.body.data.sessions[0].current, true);

    // New refresh token works and rotates cleanly
    const refreshRes = await request(env.app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: newTokens.refreshToken });
    assert.equal(refreshRes.status, 200);
    const rotated = refreshRes.body.data?.token;
    assert.ok(rotated?.accessToken);
    assert.ok(rotated?.refreshToken);

    // Old password login fails, new password login + logout work cleanly
    const badLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .send({ email: user.email, password: "OldPassword123!" });
    assert.equal(badLogin.status, 401);

    const logoutRes = await request(env.app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${rotated.accessToken}`)
      .send({ refreshToken: rotated.refreshToken });
    assert.equal(logoutRes.status, 200);

    const goodLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .send({ email: user.email, password: "NewPassword456!" });
    assert.equal(goodLogin.status, 200);
  });
});
