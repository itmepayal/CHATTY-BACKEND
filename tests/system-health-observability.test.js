import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import {
  collectSystemMetrics,
  computeOverallHealth,
  getHealthHistory,
  getHealthIncidents,
  getSystemHealthSnapshot,
  probeCloudinary,
  probeGeminiAi,
  probeMongoDb,
  probeRedis,
  probeResendEmail,
  probeTurnServer,
  resetHealthMonitoringState,
  runHealthProbe,
} from "../src/modules/admin/system/system-health.service.js";

test("System Health & Observability Enterprise Suite", async (t) => {
  await t.test("1. unit: collectSystemMetrics computes normalized CPU, V8 heapLimitMb, and event loop stats", () => {
    const metrics = collectSystemMetrics();
    assert.ok(metrics.uptimeSec >= 0);
    assert.ok(metrics.nodeVersion.startsWith("v"));
    assert.ok(metrics.cpu.cores >= 1);
    assert.equal(metrics.cpu.isLoadDerivedEstimate, true);
    assert.ok(metrics.cpu.utilizationPct >= 0 && metrics.cpu.utilizationPct <= 100);
    assert.ok(metrics.memory.heapLimitMb > 0);
    assert.ok(metrics.memory.heapUsedMb > 0);
    assert.ok(metrics.memory.heapUsagePct >= 0 && metrics.memory.heapUsagePct <= 100);
    assert.ok(metrics.memory.systemTotalMb >= metrics.memory.systemUsedMb);
    assert.ok(metrics.eventLoop.meanMs >= 0);
    assert.ok(metrics.eventLoop.p95Ms >= 0);
  });

  await t.test("2. unit: computeOverallHealth enforces critical MongoDB down and feature-flag degradation rules", () => {
    const healthyComponents = [
      { key: "mongodb", name: "MongoDB", status: "healthy", critical: true },
      { key: "redis", name: "Redis", status: "not_configured", critical: false },
      { key: "resend", name: "Email", status: "healthy", critical: false },
      { key: "gemini", name: "Gemini", status: "not_configured", critical: false },
      { key: "cloudinary", name: "Cloudinary", status: "healthy", critical: false },
      { key: "turn", name: "TURN", status: "not_configured", critical: false },
    ];

    assert.equal(
      computeOverallHealth(healthyComponents, { aiAssistantEnabled: false, callsEnabled: false }).status,
      "healthy",
    );

    // MongoDB down => overall down
    const dbDown = healthyComponents.map((c) => (c.key === "mongodb" ? { ...c, status: "down" } : c));
    assert.equal(computeOverallHealth(dbDown, { aiAssistantEnabled: false, callsEnabled: false }).status, "down");

    // Calls enabled + TURN not_configured => degraded
    assert.equal(
      computeOverallHealth(healthyComponents, { aiAssistantEnabled: false, callsEnabled: true }).status,
      "degraded",
    );

    // AI enabled + Gemini not_configured => degraded
    assert.equal(
      computeOverallHealth(healthyComponents, { aiAssistantEnabled: true, callsEnabled: false }).status,
      "degraded",
    );

    // Non-critical dependency down => degraded (not down)
    const resendDown = healthyComponents.map((c) => (c.key === "resend" ? { ...c, status: "down" } : c));
    assert.equal(
      computeOverallHealth(resendDown, { aiAssistantEnabled: false, callsEnabled: false }).status,
      "degraded",
    );
  });

  await t.test("3. unit: probeRedis performs real TCP RESP PING and handles missing/unreachable targets", async () => {
    const notConfigured = await probeRedis({ redisUrl: "" });
    assert.equal(notConfigured.status, "not_configured");
    assert.deepEqual(notConfigured.requiredEnvVars, ["REDIS_URL"]);

    // Spin up a minimal local mock Redis TCP server
    const server = net.createServer((socket) => {
      socket.on("data", (chunk) => {
        if (chunk.toString().includes("PING")) {
          socket.write("+PONG\r\n");
        }
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    let alice = null;
    let bob = null;

    try {
      const healthy = await probeRedis({ redisUrl: `redis://127.0.0.1:${port}`, timeoutMs: 1500 });
      assert.equal(healthy.status, "healthy");
      assert.ok(healthy.latencyMs >= 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // Closed port => down without leaking host/port secrets
    const down = await probeRedis({ redisUrl: `redis://127.0.0.1:${port}`, timeoutMs: 1000 });
    assert.equal(down.status, "down");
    assert.ok(!down.message.includes(String(port)));
  });

  await t.test("4. unit: probeGeminiAi, probeCloudinary, probeTurnServer, probeResendEmail handle healthy/invalid/timeout without secret leaks", async () => {
    const prevTurnUrl = process.env.TURN_URL;
    delete process.env.TURN_URL;
    let alice = null;
    let bob = null;

    try {
      const turnDisabled = await probeTurnServer({
        callsEnabled: false,
        iceConfigOverride: { iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }], turnOperational: false },
      });
      assert.equal(turnDisabled.status, "not_configured");

      const turnEnabledNoTurn = await probeTurnServer({
        callsEnabled: true,
        iceConfigOverride: { iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }], turnOperational: false },
      });
      assert.equal(turnEnabledNoTurn.status, "degraded");

      process.env.TURN_URL = "turn:turn.example.com:3478";
      const turnHealthy = await probeTurnServer({
        callsEnabled: true,
        iceConfigOverride: {
          iceServers: [{ urls: ["turn:turn.example.com:3478"], username: "secretuser", credential: "secretpass" }],
          turnOperational: true,
        },
      });
      assert.equal(turnHealthy.status, "healthy");
      assert.ok(!JSON.stringify(turnHealthy).includes("secretpass"));
    } finally {
      if (prevTurnUrl !== undefined) process.env.TURN_URL = prevTurnUrl;
      else delete process.env.TURN_URL;
    }

    const geminiHealthy = await probeGeminiAi({
      aiEnabled: true,
      apiKey: "AIzaFakeKey123",
      geminiClientOverride: {
        models: { list: async () => ({ page: [] }) },
      },
    });
    assert.equal(geminiHealthy.status, "healthy");

    const geminiTimeout = await probeGeminiAi({
      aiEnabled: true,
      apiKey: "AIzaFakeKey123",
      timeoutMs: 40,
      geminiClientOverride: {
        models: { list: () => new Promise(() => {}) },
      },
    });
    assert.equal(geminiTimeout.status, "down");
    assert.ok(!JSON.stringify(geminiTimeout).includes("AIzaFakeKey123"));

    const cloudinaryHealthy = await probeCloudinary({
      cloudName: "demo",
      apiKey: "12345",
      apiSecret: "supersecret",
      cloudinaryOverride: { api: { ping: async () => ({ status: "ok" }) } },
    });
    assert.equal(cloudinaryHealthy.status, "healthy");

    const cloudinaryInvalid = await probeCloudinary({
      cloudName: "demo",
      apiKey: "12345",
      apiSecret: "supersecret",
      cloudinaryOverride: {
        api: {
          ping: async () => {
            const err = new Error("Invalid api_key");
            err.http_code = 401;
            throw err;
          },
        },
      },
    });
    assert.equal(cloudinaryInvalid.status, "down");
    assert.ok(!JSON.stringify(cloudinaryInvalid).includes("supersecret"));

    const resendHealthy = await probeResendEmail({
      resendClientOverride: {
        domains: {
          list: async () => ({
            data: { data: [{ name: "send.itspayal.in", status: "verified" }] },
            error: null,
          }),
        },
      },
    });
    // Depending on RESEND_API_KEY in test env, it's either healthy or not_configured
    assert.ok(["healthy", "not_configured"].includes(resendHealthy.status));
  });

  await t.test("5. unit: runHealthProbe records bounded 60-sample history, deduplicates incidents, and caches snapshot", async () => {
    resetHealthMonitoringState();

    const makeProbes = (mongoStatus) => [
      Promise.resolve({ key: "mongodb", name: "MongoDB", status: mongoStatus, critical: true, latencyMs: 5, checkedAt: new Date().toISOString() }),
      Promise.resolve({ key: "redis", name: "Redis", status: "not_configured", critical: false, latencyMs: null, checkedAt: new Date().toISOString() }),
      Promise.resolve({ key: "resend", name: "Email / Resend", status: "healthy", critical: false, latencyMs: 12, checkedAt: new Date().toISOString() }),
      Promise.resolve({ key: "gemini", name: "Gemini AI", status: "not_configured", critical: false, latencyMs: null, checkedAt: new Date().toISOString() }),
      Promise.resolve({ key: "cloudinary", name: "Cloudinary", status: "healthy", critical: false, latencyMs: 22, checkedAt: new Date().toISOString() }),
      Promise.resolve({ key: "turn", name: "TURN / WebRTC", status: "not_configured", critical: false, latencyMs: null, checkedAt: new Date().toISOString() }),
    ];

    const settings = { aiAssistantEnabled: false, callsEnabled: false };

    // Healthy baseline (no incident logged)
    const s1 = await runHealthProbe({ settingsOverride: settings, probesOverride: makeProbes("healthy") });
    assert.equal(s1.status, "healthy");
    assert.equal(getHealthIncidents().length, 0);

    // Transition to down -> 1 incident
    const s2 = await runHealthProbe({ settingsOverride: settings, probesOverride: makeProbes("down") });
    assert.equal(s2.status, "down");
    assert.equal(getHealthIncidents().length, 1);
    assert.equal(getHealthIncidents()[0].componentKey, "mongodb");
    assert.equal(getHealthIncidents()[0].currentStatus, "down");

    // Repeated down -> deduplicated (still 1 incident)
    await runHealthProbe({ settingsOverride: settings, probesOverride: makeProbes("down") });
    assert.equal(getHealthIncidents().length, 1);

    // Recovery -> 1 recovery incident
    await runHealthProbe({ settingsOverride: settings, probesOverride: makeProbes("healthy") });
    assert.equal(getHealthIncidents().length, 2);
    assert.equal(getHealthIncidents()[0].currentStatus, "healthy");

    // History cap <= 60
    for (let i = 0; i < 65; i++) {
      await runHealthProbe({ settingsOverride: settings, probesOverride: makeProbes("healthy") });
    }
    assert.equal(getHealthHistory().length, 60);
  });

  await t.test("6. integration: /health, removed probe 404s, RBAC-gated admin health endpoints, probe rate limit, audit log, and Socket.IO /admin auth", async () => {
    resetHealthMonitoringState();
    const { app, port } = await setupTestEnvironment();

    let alice = null;
    let bob = null;

    try {
      // Consolidated public health endpoint (server + DB ping)
      const publicHealthRes = await request(app).get("/health").expect(200);
      assert.equal(publicHealthRes.body.status, "ok");
      assert.ok(publicHealthRes.body.timestamp);

      // Removed probe endpoints return 404
      for (const removedProbe of ["/healthz", "/live", "/livez", "/ready", "/readyz"]) {
        await request(app).get(removedProbe).expect(404);
      }

      // Unauthenticated -> 401
      await request(app).get("/api/v1/admin/system/health").expect(401);

      ({ alice, bob } = await createAndLoginUsers(app, port));

      // Non-admin -> 403
      await request(app)
        .get("/api/v1/admin/system/health")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(403);

      // Promote alice to super_admin with 2FA
      const saSecret = speakeasy.authenticator.generateSecret();
      await User.findByIdAndUpdate(alice.user._id, {
        $set: {
          role: "admin",
          adminRoles: ["super_admin"],
          adminRole: "super_admin",
          status: "active",
          twoFactorEnabled: true,
          twoFactorSecret: encryptSecret(saSecret),
          twoFactorEnrolledAt: new Date(),
        },
      });

      const step1 = await request(app)
        .post("/api/v1/admin/auth/login")
        .send({ email: "alice@test.com", password: TEST_PASSWORD })
        .expect(200);
      const code = speakeasy.authenticator.generate(saSecret);
      const step2 = await request(app)
        .post("/api/v1/admin/auth/verify-2fa")
        .send({ challengeToken: step1.body.data.challengeToken, code })
        .expect(200);
      const superAdminToken = step2.body.data.token.accessToken;

      // Authorized GET /system/health
      const healthRes = await request(app)
        .get("/api/v1/admin/system/health")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);

      const payload = healthRes.body.data;
      assert.ok(["healthy", "degraded", "down"].includes(payload.status));
      assert.ok(Array.isArray(payload.components));
      assert.ok(payload.components.find((c) => c.key === "mongodb" && c.status === "healthy"));
      assert.ok(payload.process.memory.heapLimitMb > 0);
      assert.equal(payload.process.hostname, undefined);
      assert.equal(payload.process.pid, undefined);

      // History & incidents endpoints
      const histRes = await request(app)
        .get("/api/v1/admin/system/health/history")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.ok(Array.isArray(histRes.body.data.samples));
      assert.ok(histRes.body.data.samples.length >= 1);

      const incRes = await request(app)
        .get("/api/v1/admin/system/health/incidents")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.ok(Array.isArray(incRes.body.data.incidents));

      // Manual probe -> 200 + audit log + 429 rate limited on immediate second probe
      const prevNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "development";
      try {
        const probeRes = await request(app)
          .post("/api/v1/admin/system/health/probe")
          .set("Authorization", `Bearer ${superAdminToken}`)
          .expect(200);
        assert.equal(probeRes.body.data.status !== undefined, true);

        const auditEntry = await AdminAuditLog.findOne({ action: "system.health.probe" }).lean();
        assert.ok(auditEntry);

        // Immediate second probe -> 429 rate limited
        await request(app)
          .post("/api/v1/admin/system/health/probe")
          .set("Authorization", `Bearer ${superAdminToken}`)
          .expect(429);
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
      }

      // Unauthorized Socket.IO /admin connection rejected
      const sockResult = await new Promise((resolve) => {
        const sock = ioClient(`http://127.0.0.1:${port}/admin`, {
          transports: ["polling"],
          auth: { token: bob.accessToken },
          reconnection: false,
        });
        sock.on("connect", () => {
          sock.close();
          resolve({ rejected: false });
        });
        sock.on("connect_error", (err) => {
          sock.close();
          resolve({ rejected: true, message: err.message });
        });
      });
      assert.equal(sockResult.rejected, true);

      // Also verify direct probeMongoDb against live test MongoDB
      const mongoProbe = await probeMongoDb();
      assert.equal(mongoProbe.status, "healthy");

      // Verify getSystemHealthSnapshot cache returns cached=true immediately
      const cachedSnap = await getSystemHealthSnapshot();
      assert.equal(cachedSnap.cached, true);
    } finally {
      let alice = null;
    let bob = null;

    try {
        alice?.socket?.disconnect?.();
        bob?.socket?.disconnect?.();
      } catch {}
      await teardownTestEnvironment();
    }
  });
});
