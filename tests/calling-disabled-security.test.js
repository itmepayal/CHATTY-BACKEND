import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers } from "./auth-helper.js";
import SystemSetting from "../src/modules/admin/settings/system-setting.model.js";
import { invalidateSettingsCache } from "../src/modules/admin/settings/settings.service.js";
import { CALL_SOCKET_EVENTS } from "../src/modules/calling/constants/call.constants.js";
import { resetTargetCooldowns } from "../src/modules/calling/signaling/callSignaling.js";

function emitAck(socket, event, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for ack on ${event}`)),
      timeoutMs,
    );
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

function waitSocketEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for event ${event}`)),
      timeoutMs,
    );
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

test("Disabled Audio & Video Calling Backend Security & Live Termination", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port, io } = env;
  const users = await createAndLoginUsers(app, port);
  const { alice, bob } = users;

  t.after(async () => {
    for (const u of Object.values(users)) {
      u.socket?.disconnect();
    }
    await teardownTestEnvironment(env);
  });

  await t.test("rejects 1:1 and group calling with CALLING_DISABLED while keeping messaging working", async () => {
    resetTargetCooldowns();

    // Start an active 1:1 call when enabled
    const incomingPromise = waitSocketEvent(
      bob.socket,
      CALL_SOCKET_EVENTS.CALL_INCOMING,
    );
    const inviteAck = await emitAck(alice.socket, CALL_SOCKET_EVENTS.CALL_INVITE, {
      to: String(bob.user._id),
      type: "video",
    });
    assert.equal(inviteAck.ok, true);
    const incoming = await incomingPromise;
    assert.equal(incoming.callId, inviteAck.callId);

    // Disable calling in persisted settings and terminate active calls
    await SystemSetting.findOneAndUpdate(
      { key: "global" },
      { $set: { callsEnabled: false } },
      { upsert: true },
    );
    invalidateSettingsCache();

    const { terminateAllActiveCalls } = await import(
      "../src/modules/calling/signaling/callSignaling.js"
    );
    const endedPromise = waitSocketEvent(
      alice.socket,
      CALL_SOCKET_EVENTS.CALL_ENDED,
    );
    const terminatedCount = await terminateAllActiveCalls(io, "calls-disabled-by-admin");
    assert.equal(terminatedCount, 1);
    const endedEvt = await endedPromise;
    assert.equal(endedEvt.reason, "calls-disabled-by-admin");

    // Reject new 1:1 audio & video invites with CALLING_DISABLED
    for (const type of ["audio", "video"]) {
      const blockedInvite = await emitAck(
        alice.socket,
        CALL_SOCKET_EVENTS.CALL_INVITE,
        { to: String(bob.user._id), type },
      );
      assert.equal(blockedInvite.ok, false);
      assert.equal(blockedInvite.code, "CALLING_DISABLED");
      assert.equal(blockedInvite.reason, "calls-disabled");
    }

    // Reject call acceptance with CALLING_DISABLED
    const blockedAccept = await emitAck(
      bob.socket,
      CALL_SOCKET_EVENTS.CALL_ACCEPT,
      { callId: inviteAck.callId },
    );
    assert.equal(blockedAccept.ok, false);
    assert.equal(blockedAccept.code, "CALLING_DISABLED");
    assert.equal(blockedAccept.reason, "calls-disabled");

    // Reject group call start & join with CALLING_DISABLED
    const groupRes = await request(app)
      .post("/api/v1/groups")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ name: "Disabled Call Group", members: [String(bob.user._id)] })
      .expect(201);
    const groupId = groupRes.body.data.id || groupRes.body.data._id;

    const blockedGStart = await emitAck(
      alice.socket,
      CALL_SOCKET_EVENTS.GCALL_START,
      { groupId, type: "audio" },
    );
    assert.equal(blockedGStart.ok, false);
    assert.equal(blockedGStart.code, "CALLING_DISABLED");
    assert.equal(blockedGStart.reason, "calls-disabled");

    const blockedGJoin = await emitAck(
      bob.socket,
      CALL_SOCKET_EVENTS.GCALL_JOIN,
      { groupId },
    );
    assert.equal(blockedGJoin.ok, false);
    assert.equal(blockedGJoin.code, "CALLING_DISABLED");
    assert.equal(blockedGJoin.reason, "calls-disabled");

    // Normal messaging remains completely unaffected
    const msgRes = await request(app)
      .post(`/api/v1/messages/send/${bob.user._id}`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ text: "Hello while calling is disabled" })
      .expect(201);
    assert.equal(msgRes.body.success, true);

    // Re-enable calling -> invites work again
    await SystemSetting.findOneAndUpdate(
      { key: "global" },
      { $set: { callsEnabled: true } },
      { upsert: true },
    );
    invalidateSettingsCache();
    resetTargetCooldowns();

    const restoredInvite = await emitAck(
      alice.socket,
      CALL_SOCKET_EVENTS.CALL_INVITE,
      { to: String(bob.user._id), type: "audio" },
    );
    assert.equal(restoredInvite.ok, true);
  });
});
