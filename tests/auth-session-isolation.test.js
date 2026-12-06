import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import Session from "../src/modules/auth/models/session.model.js";
import User from "../src/modules/users/models/users.model.js";

describe("Independent authentication sessions", () => {
  let env;
  let user;

  before(async () => {
    env = await setupTestEnvironment();
    user = await User.create({
      fullName: "Session Isolation",
      username: "session_isolation",
      email: "session-isolation@test.com",
      password: "Password123!",
      role: "user",
      loginAlerts: false,
    });
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  it("logs out only the session whose access token was used", async () => {
    const login = () => request(env.app)
      .post("/api/v1/auth/login")
      .send({ email: user.email, password: "Password123!" });

    const [web, mobile] = await Promise.all([login(), login()]);
    assert.equal(web.status, 200);
    assert.equal(mobile.status, 200);
    const webToken = web.body.data.token.accessToken;
    const mobileToken = mobile.body.data.token.accessToken;

    const webSessionId = jwt.decode(webToken).sessionId;
    const mobileSessionId = jwt.decode(mobileToken).sessionId;
    assert.notEqual(webSessionId, mobileSessionId);

    const logout = await request(env.app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${mobileToken}`);
    assert.equal(logout.status, 200);

    const sessions = await Session.find({ userId: user._id }).sort({ createdAt: 1 });
    assert.equal(sessions.find((session) => String(session._id) === webSessionId).revoked, false);
    assert.equal(sessions.find((session) => String(session._id) === mobileSessionId).revoked, true);

    assert.equal((await request(env.app).get("/api/v1/auth/check").set("Authorization", `Bearer ${webToken}`)).status, 200);
    assert.equal((await request(env.app).get("/api/v1/auth/check").set("Authorization", `Bearer ${mobileToken}`)).status, 401);
  });

  it("does not treat an unidentified logout as logout from all devices", async () => {
    await Session.deleteMany({ userId: user._id });
    const web = await request(env.app)
      .post("/api/v1/auth/login")
      .send({ email: user.email, password: "Password123!" });
    const mobile = await request(env.app)
      .post("/api/v1/auth/login")
      .send({ email: user.email, password: "Password123!" });
    assert.equal(web.status, 200);
    assert.equal(mobile.status, 200);

    const logout = await request(env.app).post("/api/v1/auth/logout").send({});
    assert.equal(logout.status, 200);
    assert.equal(await Session.countDocuments({ userId: user._id, revoked: false }), 2);
  });
});
