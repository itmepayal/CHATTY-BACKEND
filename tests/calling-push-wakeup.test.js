import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { io as ioClient } from "socket.io-client";
import {
  setupTestEnvironment,
  teardownTestEnvironment,
} from "./test-env.js";
import { createAndLoginUsers } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";
import PushEndpoint, {
  PUSH_PLATFORMS,
  PUSH_PROVIDERS,
} from "../src/modules/notifications/models/push-endpoint.model.js";
import NotificationOutbox from "../src/modules/notifications/models/notification-outbox.model.js";
import Call from "../src/modules/calling/models/call.model.js";
import { CALL_SOCKET_EVENTS } from "../src/modules/calling/constants/call.constants.js";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function connectSocket(port, session) {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: session.accessToken },
      extraHeaders: { Cookie: session.cookies },
      transports: ["websocket"],
      reconnection: false,
    });
    const timer = setTimeout(
      () => reject(new Error("Timed out reconnecting socket")),
      4000,
    );
    socket.on("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on("connect_error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test("calling push wakeup & caller metadata hydration lifecycle", async () => {
  const env = await setupTestEnvironment();
  let extraBobSocket = null;
  try {
    const users = await createAndLoginUsers(env.app, env.port);
    const { alice, bob } = users;

    // Give Alice an avatar URL to verify avatar propagation across CALL_INCOMING and call:get-state
    const aliceAvatarUrl = "https://cdn.example.com/avatars/alice.png";
    await User.updateOne(
      { _id: alice.user._id },
      { $set: { avatar: { url: aliceAvatarUrl, publicId: "alice_avatar" } } },
    );

    // Reconnect Alice so her socket session loads the updated avatar
    alice.socket.disconnect();
    await delay(100);
    alice.socket = await connectSocket(env.port, alice);

    // 1. Online call: CALL_INCOMING carries caller avatar and can accept/end
    const onlineIncomingPromise = new Promise((resolve) => {
      bob.socket.once(CALL_SOCKET_EVENTS.CALL_INCOMING, resolve);
    });
    const onlineInviteAck = await new Promise((resolve) => {
      alice.socket.emit(
        CALL_SOCKET_EVENTS.CALL_INVITE,
        { to: String(bob.user._id), type: "video" },
        resolve,
      );
    });
    assert.equal(onlineInviteAck.ok, true, JSON.stringify(onlineInviteAck));
    const onlineIncoming = await onlineIncomingPromise;
    assert.equal(onlineIncoming.callId, onlineInviteAck.callId);
    assert.equal(onlineIncoming.fromName, "Alice A");
    assert.equal(onlineIncoming.avatar, aliceAvatarUrl);
    assert.equal(onlineIncoming.type, "video");

    const endAck = await new Promise((resolve) => {
      alice.socket.emit(
        CALL_SOCKET_EVENTS.CALL_END,
        { callId: onlineInviteAck.callId },
        resolve,
      );
    });
    assert.equal(endAck.ok, true);
    await delay(120);

    // 2. Offline callee WITHOUT PushEndpoint still fails with reason: "offline"
    bob.socket.disconnect();
    await delay(150);

    const noPushAck = await new Promise((resolve) => {
      alice.socket.emit(
        CALL_SOCKET_EVENTS.CALL_INVITE,
        { to: String(bob.user._id), type: "audio" },
        resolve,
      );
    });
    assert.equal(noPushAck.ok, false);
    assert.equal(noPushAck.reason, "offline");

    // 3. Offline callee WITH active PushEndpoint succeeds & enqueues push wakeup
    await PushEndpoint.deleteMany({});
    await NotificationOutbox.deleteMany({});
    await PushEndpoint.create({
      userId: bob.user._id,
      deviceId: "bob-android-1",
      provider: PUSH_PROVIDERS.EXPO,
      platform: PUSH_PLATFORMS.ANDROID,
      endpointHash: crypto
        .createHash("sha256")
        .update("ExponentPushToken[bob-test-token]")
        .digest("hex"),
      token: "ExponentPushToken[bob-test-token]",
      isActive: true,
      isRevoked: false,
    });

    const pushInviteAck = await new Promise((resolve) => {
      alice.socket.emit(
        CALL_SOCKET_EVENTS.CALL_INVITE,
        { to: String(bob.user._id), type: "video" },
        resolve,
      );
    });
    assert.equal(pushInviteAck.ok, true, JSON.stringify(pushInviteAck));
    assert.ok(pushInviteAck.callId);

    const persistedCall = await Call.findOne({ callId: pushInviteAck.callId }).lean();
    assert.ok(persistedCall);
    assert.equal(persistedCall.status, "ringing");

    // Wait briefly for async push outbox enqueue
    let queuedPush = null;
    for (let i = 0; i < 20; i += 1) {
      queuedPush = await NotificationOutbox.findOne({
        recipientId: bob.user._id,
        type: "call_incoming_video",
      }).lean();
      if (queuedPush) break;
      await delay(100);
    }
    assert.ok(queuedPush, "Expected incoming call push outbox record for push-reachable offline callee");
    assert.equal(queuedPush.androidChannelId, "chatty_calls_urgent_v2");
    assert.equal(queuedPush.data?.callId, pushInviteAck.callId);
    assert.equal(queuedPush.data?.callerAvatar, aliceAvatarUrl);

    // 4. Bob wakes up & connects socket, then hydrates via call:get-state
    extraBobSocket = await connectSocket(env.port, bob);
    const stateAck = await new Promise((resolve) => {
      extraBobSocket.emit("call:get-state", { callId: pushInviteAck.callId }, resolve);
    });
    assert.equal(stateAck.ok, true);
    assert.equal(stateAck.callState.callId, pushInviteAck.callId);
    assert.equal(stateAck.callState.state, "ringing");
    assert.equal(stateAck.callState.type, "video");
    assert.equal(stateAck.callState.callerId, String(alice.user._id));
    assert.equal(stateAck.callState.callerName, "Alice A");
    assert.equal(stateAck.callState.callerAvatar, aliceAvatarUrl);

    const acceptAck = await new Promise((resolve) => {
      extraBobSocket.emit(
        CALL_SOCKET_EVENTS.CALL_ACCEPT,
        { callId: pushInviteAck.callId },
        resolve,
      );
    });
    assert.equal(acceptAck.ok, true);

    const hangupAck = await new Promise((resolve) => {
      extraBobSocket.emit(
        CALL_SOCKET_EVENTS.CALL_END,
        { callId: pushInviteAck.callId },
        resolve,
      );
    });
    assert.equal(hangupAck.ok, true);
  } finally {
    if (extraBobSocket?.connected) extraBobSocket.disconnect();
    await teardownTestEnvironment();
  }
});
