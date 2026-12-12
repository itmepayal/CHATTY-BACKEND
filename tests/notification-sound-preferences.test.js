import test from "node:test";
import assert from "node:assert/strict";
import { buildExpoPushMessage } from "../src/modules/notifications/services/expo-push.service.js";
import { buildFcmMessage } from "../src/modules/notifications/services/fcm.service.js";
import { resolvePreferenceChannelId } from "../src/modules/notifications/services/push-outbox.service.js";

test("push notification sound and vibration preferences select native channel behavior", () => {
  const baseChannel = "chatty_messages_normal";
  assert.equal(resolvePreferenceChannelId(baseChannel, true, true), baseChannel);
  assert.equal(resolvePreferenceChannelId(baseChannel, false, true), `${baseChannel}_silent`);
  assert.equal(resolvePreferenceChannelId(baseChannel, true, false), `${baseChannel}_no_vibration`);
  assert.equal(resolvePreferenceChannelId(baseChannel, false, false), `${baseChannel}_silent_no_vibration`);
  assert.equal(
    resolvePreferenceChannelId("chatty_calls_urgent", true, true),
    "chatty_calls_urgent_v2",
  );

  const expoMessage = buildExpoPushMessage({
    token: "ExpoPushToken[test]",
    title: "Chatty",
    sound: null,
    channelId: `${baseChannel}_silent_no_vibration`,
  });
  assert.equal(expoMessage.sound, null);
  assert.equal(expoMessage.channelId, `${baseChannel}_silent_no_vibration`);

  const androidFcm = buildFcmMessage({
    token: "test-token",
    androidChannelId: `${baseChannel}_silent_no_vibration`,
    soundEnabled: false,
    vibrationEnabled: false,
  }).message;
  assert.equal(androidFcm.android.notification.channel_id, `${baseChannel}_silent_no_vibration`);
  assert.equal("default_sound" in androidFcm.android.notification, false);
  assert.equal("default_vibrate_timings" in androidFcm.android.notification, false);

  const iosFcm = buildFcmMessage({
    token: "test-token",
    platform: "ios",
    soundEnabled: false,
  }).message;
  assert.equal("sound" in iosFcm.apns.payload.aps, false);
});
