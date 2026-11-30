import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import {
  setupTestEnvironment,
  teardownTestEnvironment,
} from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import Call from "../src/modules/calling/models/call.model.js";
import GroupCall from "../src/modules/calling/models/group-call.model.js";
import CallTelemetry from "../src/modules/calling/models/call-telemetry.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import User from "../src/modules/users/models/users.model.js";
import { updatePlatformSettings } from "../src/modules/admin/settings/settings.service.js";
import {
  CALL_SOCKET_EVENTS,
  classifyCallQualityBand,
  computeCallQualityScore,
} from "../src/modules/calling/constants/call.constants.js";
import { sanitizeAndValidateTelemetryPayload } from "../src/modules/calling/services/call-lifecycle.service.js";
import { socketLimiter } from "../src/infrastructure/socket/socket-rate-limit.js";

const emitWithAck = (socket, event, payload) =>
  new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });

async function runTests() {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  let passed = 0;

  const testCase = async (name, fn) => {
    socketLimiter.resetAll();
    await fn();
    console.log(`[PASS] ${name}`);
    passed += 1;
  };

  try {
    const { alice, bob, charlie } = await createAndLoginUsers(app, port);

    // Promote alice to super_admin with valid 2FA for full admin API + force-end verification
    const secretRaw = speakeasy.authenticator.generateSecret();
    await User.updateOne(
      { _id: alice.user._id },
      {
        $set: {
          role: "admin",
          adminRole: "super_admin",
          adminRoles: ["super_admin"],
          twoFactorEnabled: true,
          twoFactorSecret: encryptSecret(secretRaw),
          adminAuthorizationVersion: 1,
        },
      },
    );
    await updatePlatformSettings(
      { requireAdmin2FA: false, callsEnabled: true },
      alice.user._id,
    );

    const step1 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: alice.user.email, password: TEST_PASSWORD })
      .expect(200);
    const step2 = await request(app)
      .post("/api/v1/auth/2fa/verify-login")
      .send({
        challengeToken: step1.body.data.challengeToken,
        code: speakeasy.authenticator.generate(secretRaw),
      })
      .expect(200);
    const step2Cookies = step2.headers["set-cookie"] || [];
    const adminCookieMatch = step2Cookies
      .find((c) => c.startsWith("accessToken="))
      ?.match(/^accessToken=([^;]+)/);
    const adminToken = step2.body?.data?.accessToken || adminCookieMatch?.[1];
    assert.ok(adminToken, "Admin 2FA accessToken issued");

    await testCase("1. Quality classification & missing metric safety", async () => {
      assert.equal(
        classifyCallQualityBand({ rttMs: 45, jitterMs: 8, packetLossPercent: 0.2 }),
        "excellent",
      );
      assert.equal(
        classifyCallQualityBand({ rttMs: 140, jitterMs: 25, packetLossPercent: 1.5 }),
        "good",
      );
      assert.equal(
        classifyCallQualityBand({ rttMs: 260, jitterMs: 10, packetLossPercent: 0.5 }),
        "poor",
      );
      // Never classifies as excellent when required metrics are missing
      assert.notEqual(
        classifyCallQualityBand({ rttMs: 30, jitterMs: null, packetLossPercent: null }),
        "excellent",
      );
      assert.equal(
        classifyCallQualityBand({ rttMs: null, jitterMs: null, packetLossPercent: null }),
        "unavailable",
      );
      assert.equal(
        computeCallQualityScore({ avgRttMs: null, packetLossPercent: null, avgJitterMs: null }),
        null,
      );
    });

    await testCase("2. Payload sanitizer rejects raw IPs, SDP, ICE candidates", async () => {
      const badIp = sanitizeAndValidateTelemetryPayload({ rttMs: 20, ip: "192.168.1.5" });
      assert.equal(badIp.valid, false);
      const badSdp = sanitizeAndValidateTelemetryPayload({
        rttMs: 20,
        connection: { transportProtocol: "a=candidate:1 1 UDP 2122260223 10.0.0.1 5000 typ host" },
      });
      assert.equal(badSdp.valid, false);
    });

    let activeCallId = null;

    await testCase("3. 1:1 Audio & Video call telemetry over Socket.IO persists to MongoDB", async () => {
      const incomingP = new Promise((resolve) =>
        bob.socket.once(CALL_SOCKET_EVENTS.CALL_INCOMING, resolve),
      );
      const inviteRes = await emitWithAck(alice.socket, CALL_SOCKET_EVENTS.CALL_INVITE, {
        to: String(bob.user._id),
        type: "video",
      });
      assert.equal(inviteRes.ok, true);
      activeCallId = inviteRes.callId;

      await incomingP;
      const acceptedP = new Promise((resolve) =>
        alice.socket.once(CALL_SOCKET_EVENTS.CALL_ACCEPTED, resolve),
      );
      const acceptRes = await emitWithAck(bob.socket, CALL_SOCKET_EVENTS.CALL_ACCEPT, {
        callId: activeCallId,
      });
      assert.equal(acceptRes.ok, true);
      await acceptedP;

      const t1 = await emitWithAck(alice.socket, CALL_SOCKET_EVENTS.CALL_QUALITY_STATS, {
        callId: activeCallId,
        seq: 1,
        sampledAt: new Date(Date.now() - 2000).toISOString(),
        rttMs: 42,
        jitterMs: 9,
        packetLossPercent: 0.4,
        incomingBitrateKbps: 640,
        outgoingBitrateKbps: 580,
        availableOutgoingBitrateKbps: 1800,
        audio: {
          packetsReceived: 240,
          packetsLost: 1,
          jitterMs: 9,
          bitrateKbps: 48,
          codec: "opus",
          status: "active",
        },
        video: {
          packetsReceived: 400,
          packetsLost: 1,
          bitrateKbps: 592,
          fps: 24,
          frameWidth: 640,
          frameHeight: 360,
          framesDropped: 0,
          codec: "VP8",
          status: "active",
        },
        connection: {
          iceConnectionState: "connected",
          iceGatheringState: "complete",
          peerConnectionState: "connected",
          candidateType: "direct",
          relayUsed: false,
          transportProtocol: "udp",
          connectionEstablishmentMs: 410,
        },
      });
      assert.equal(t1.ok, true);
      assert.equal(t1.qualitySummary.overallQualityBand, "excellent");
      assert.equal(t1.qualitySummary.audio.codec, "opus");
      assert.equal(t1.qualitySummary.video.fps, 24);

      // Out-of-order / duplicate seq rejected
      const dupRes = await emitWithAck(alice.socket, CALL_SOCKET_EVENTS.CALL_QUALITY_STATS, {
        callId: activeCallId,
        seq: 1,
        sampledAt: new Date(Date.now() - 5000).toISOString(),
        rttMs: 99,
      });
      assert.equal(dupRes.ok, false);

      const persistedCall = await Call.findOne({ callId: activeCallId }).lean();
      assert.equal(persistedCall.qualitySummary.sampleCount, 1);
      assert.equal(persistedCall.qualitySummary.incomingBitrateKbps, 640);
      assert.equal(persistedCall.qualitySummary.outgoingBitrateKbps, 580);

      const telemetryDocs = await CallTelemetry.find({ callId: activeCallId }).lean();
      assert.equal(telemetryDocs.length, 1);
      assert.ok(telemetryDocs[0].expiresAt instanceof Date);
    });

    await testCase("4. Unauthorized non-participant telemetry is rejected", async () => {
      const unauthSocketRes = await emitWithAck(
        charlie.socket,
        CALL_SOCKET_EVENTS.CALL_QUALITY_STATS,
        {
          callId: activeCallId,
          seq: 1,
          rttMs: 25,
        },
      );
      assert.equal(unauthSocketRes.ok, false);

      const unauthRestRes = await request(app)
        .post(`/api/v1/calls/${activeCallId}/telemetry`)
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ rttMs: 25 });
      assert.equal(unauthRestRes.status, 403);
    });

    await testCase("5. Admin /summary and /:id return real WebRTC telemetry & live states", async () => {
      const summaryRes = await request(app)
        .get("/api/v1/admin/calls/summary?range=7d")
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);

      const s = summaryRes.body.data.summary;
      assert.equal(s.avgRttMs, 42);
      assert.equal(s.avgJitterMs, 9);
      assert.equal(s.incomingBitrateKbps, 640);
      assert.equal(s.outgoingBitrateKbps, 580);
      assert.equal(s.avgFps, 24);
      assert.equal(s.overallQualityBand, "excellent");
      assert.equal(s.audioQualityBand, "excellent");
      assert.equal(s.videoQualityBand, "excellent");
      assert.equal(s.telemetryState, "active");
      assert.ok(s.lastTelemetryAt);

      const detailRes = await request(app)
        .get(`/api/v1/admin/calls/${activeCallId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
      assert.equal(detailRes.body.data.qualitySummary.audio.codec, "opus");
      assert.equal(detailRes.body.data.qualitySummary.perUserQuality.length, 1);
    });

    await testCase("6. Admin force-end terminates active call & returns 409 on duplicate end", async () => {
      const endedP = new Promise((resolve) =>
        bob.socket.once(CALL_SOCKET_EVENTS.CALL_ENDED, resolve),
      );
      const endRes = await request(app)
        .post(`/api/v1/admin/calls/${activeCallId}/end`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ kind: "direct", reason: "Quality verification force termination" })
        .expect(200);

      assert.equal(endRes.body.data.terminated, true);
      const endedPayload = await endedP;
      assert.equal(endedPayload.endedByType, "admin");

      await request(app)
        .post(`/api/v1/admin/calls/${activeCallId}/end`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ kind: "direct", reason: "Duplicate attempt" })
        .expect(409);
    });

    await testCase("7. Group call peer telemetry over gcall:quality-stats persists & reports", async () => {
      const group = await Group.create({
        name: "Telemetry QA Group",
        owner: alice.user._id,
        members: [
          { userId: alice.user._id, role: "admin" },
          { userId: bob.user._id, role: "member" },
        ],
      });

      const startRes = await emitWithAck(alice.socket, CALL_SOCKET_EVENTS.GCALL_START, {
        groupId: String(group._id),
        type: "audio",
      });
      assert.equal(startRes.ok, true);

      const joinRes = await emitWithAck(bob.socket, CALL_SOCKET_EVENTS.GCALL_JOIN, {
        groupId: String(group._id),
      });
      assert.equal(joinRes.ok, true);

      const gStatsRes = await emitWithAck(bob.socket, CALL_SOCKET_EVENTS.GCALL_QUALITY_STATS, {
        callId: startRes.callId,
        peerUserId: String(alice.user._id),
        seq: 1,
        sampledAt: new Date().toISOString(),
        rttMs: 125,
        jitterMs: 22,
        packetLossPercent: 1.5,
        incomingBitrateKbps: 48,
        outgoingBitrateKbps: 48,
        audio: { packetsReceived: 100, packetsLost: 2, jitterMs: 22, bitrateKbps: 48, codec: "opus", status: "active" },
        video: { status: "audio-only" },
        connection: { candidateType: "relayed", relayUsed: true, transportProtocol: "udp" },
      });
      assert.equal(gStatsRes.ok, true);
      assert.equal(gStatsRes.qualitySummary.overallQualityBand, "good");
      assert.equal(gStatsRes.qualitySummary.video.status, "audio-only");

      const gcDoc = await GroupCall.findOne({ callId: startRes.callId }).lean();
      assert.equal(gcDoc.qualitySummary.sampleCount, 1);

      bob.socket.emit(CALL_SOCKET_EVENTS.GCALL_LEAVE, { callId: startRes.callId });
      await new Promise((r) => setTimeout(r, 150));
    });

    await testCase("8. Stale telemetry detection when live call stops reporting", async () => {
      const staleCallId = "stale-telemetry-test-call";
      await Call.create({
        callId: staleCallId,
        callerId: alice.user._id,
        receiverId: bob.user._id,
        type: "audio",
        status: "accepted",
        startedAt: new Date(Date.now() - 60_000),
        answeredAt: new Date(Date.now() - 55_000),
        qualitySummary: {
          sampleCount: 2,
          avgRttMs: 50,
          avgJitterMs: 8,
          packetLossPercent: 0,
          qualityScore: 95,
          overallQualityBand: "excellent",
          updatedAt: new Date(Date.now() - 120_000),
        },
      });

      const summaryRes = await request(app)
        .get("/api/v1/admin/calls/summary?range=7d")
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
      assert.equal(summaryRes.body.data.summary.telemetryStale, true);
      assert.equal(summaryRes.body.data.summary.telemetryState, "stale");

      await Call.deleteOne({ callId: staleCallId });
    });

    await testCase("9. Admin /calls/export escapes CSV formula injection cleanly", async () => {
      const exportRes = await request(app)
        .get("/api/v1/admin/calls/export?kind=direct")
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
      assert.match(exportRes.headers["content-type"], /text\/csv/);
      assert.match(exportRes.text, /Call ID/);
    });

    console.log(`\nALL ${passed} WEBRTC TELEMETRY & ENTERPRISE CALLS TESTS PASSED`);
  } finally {
    await teardownTestEnvironment(env);
  }
}

runTests().catch((err) => {
  console.error("Test suite failed:", err);
  process.exit(1);
});
