import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers } from "./auth-helper.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import Group from "../src/modules/groups/models/group.model.js";

const subtle = globalThis.crypto?.subtle;
const ECDH = { name: "ECDH", namedCurve: "P-256" };

async function createPublicJwk() {
  const pair = await subtle.generateKey(ECDH, true, ["deriveBits"]);
  return subtle.exportKey("jwk", pair.publicKey);
}

const b64 = (str) => Buffer.from(str, "utf8").toString("base64");

test("MLS v3 Backend Preparation: Device Isolation, Atomic KeyPackage Claim, Epoch CAS & Revocation", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  const users = await createAndLoginUsers(app, port, { makeContacts: false });
  const alice = users.alice;
  const bob = users.bob;
  const charlie = users.charlie;
  const aliceId = String(alice.user._id);
  const bobId = String(bob.user._id);

  try {
    // Establish mutual contact ONLY between Alice and Bob (Charlie remains a stranger)
    await Contact.insertMany([
      { ownerId: alice.user._id, contactId: bob.user._id },
      { ownerId: bob.user._id, contactId: alice.user._id },
    ]);

    const aliceAndroidPub = await createPublicJwk();
    const aliceWebPub = await createPublicJwk();
    const bobAndroidPub = await createPublicJwk();
    const charliePub = await createPublicJwk();

    await t.test("1. Reject private key material in device registration", async () => {
      const privateLeak = { ...aliceAndroidPub, d: "SECRET_PRIVATE_KEY" };
      const res = await request(app)
        .post("/api/v1/e2ee/devices")
        .set("Cookie", alice.cookies)
        .send({
          deviceId: "alice-android-1",
          deviceName: "Pixel 9",
          platform: "android",
          publicKey: privateLeak,
        });
      assert.equal(res.status, 400);
    });

    await t.test(
      "2. Multi-device registration keeps sibling devices isolated and notifies mutual contact",
      async () => {
        const contactEventPromise = new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Timed out waiting for e2ee:device:changed")),
            4000,
          );
          const handler = (ev) => {
            if (ev?.userId === aliceId && ev?.deviceId === "alice-android-1") {
              clearTimeout(timer);
              bob.socket.off("e2ee:device:changed", handler);
              resolve(ev);
            }
          };
          bob.socket.on("e2ee:device:changed", handler);
        });

        const res1 = await request(app)
          .post("/api/v1/e2ee/devices")
          .set("Cookie", alice.cookies)
          .send({
            deviceId: "alice-android-1",
            deviceName: "Pixel 9",
            platform: "android",
            keyAlgorithm: "ECDH-P256",
            supportedProtocols: ["legacy-v2", "mls-v3"],
            mlsSignatureKey: b64("alice-android-sig-pub-1"),
            mlsCredentialType: "basic",
            mlsCiphersuite: 1,
            publicKey: aliceAndroidPub,
          });
        assert.ok([200, 201].includes(res1.status), `Unexpected status ${res1.status}`);
        assert.equal(res1.body.data.platform, "android");
        assert.deepEqual(res1.body.data.supportedProtocols, [
          "legacy-v2",
          "mls-v3",
        ]);

        const ev = await contactEventPromise;
        assert.equal(ev.type, "registered");
        assert.equal(ev.platform, "android");

        const res2 = await request(app)
          .post("/api/v1/e2ee/devices")
          .set("Cookie", alice.cookies)
          .send({
            deviceId: "alice-web-1",
            deviceName: "Chrome Linux",
            platform: "web",
            supportedProtocols: ["legacy-v2", "mls-v3"],
            mlsSignatureKey: b64("alice-web-sig-pub-1"),
            mlsCredentialType: "basic",
            mlsCiphersuite: 1,
            publicKey: aliceWebPub,
          });
        assert.ok([200, 201].includes(res2.status));

        const bobDevRes = await request(app)
          .post("/api/v1/e2ee/devices")
          .set("Cookie", bob.cookies)
          .send({
            deviceId: "bob-android-1",
            deviceName: "Galaxy S25",
            platform: "android",
            supportedProtocols: ["legacy-v2", "mls-v3"],
            mlsSignatureKey: b64("bob-android-sig-pub-1"),
            mlsCredentialType: "basic",
            mlsCiphersuite: 1,
            publicKey: bobAndroidPub,
          });
        assert.ok([200, 201].includes(bobDevRes.status));

        const charlieDevRes = await request(app)
          .post("/api/v1/e2ee/devices")
          .set("Cookie", charlie.cookies)
          .send({
            deviceId: "charlie-web-1",
            deviceName: "Firefox",
            platform: "web",
            supportedProtocols: ["mls-v3"],
            mlsSignatureKey: b64("charlie-sig-pub-1"),
            mlsCredentialType: "basic",
            mlsCiphersuite: 1,
            publicKey: charliePub,
          });
        assert.ok([200, 201].includes(charlieDevRes.status));

        const listRes = await request(app)
          .get("/api/v1/e2ee/devices")
          .set("Cookie", alice.cookies);
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.data.devices.length, 2);
        const android = listRes.body.data.devices.find(
          (d) => d.deviceId === "alice-android-1",
        );
        const web = listRes.body.data.devices.find(
          (d) => d.deviceId === "alice-web-1",
        );
        assert.equal(android.publicKey.x, aliceAndroidPub.x);
        assert.equal(web.publicKey.x, aliceWebPub.x);
      },
    );

    await t.test(
      "3. Publish MLS KeyPackages, reject unauthorized claims, and enforce atomic single-consume",
      async () => {
        const uploadRes = await request(app)
          .post("/api/v1/e2ee/mls/key-packages")
          .set("Cookie", bob.cookies)
          .send({
            deviceId: "bob-android-1",
            packages: [
              {
                keyPackageRef: "kp-bob-ephem-0001",
                keyPackage: b64("rfc9420-key-package-bob-ephemeral-1"),
                ciphersuite: 1,
                isLastResort: false,
              },
              {
                keyPackageRef: "kp-bob-last-0001",
                keyPackage: b64("rfc9420-key-package-bob-last-resort"),
                ciphersuite: 1,
                isLastResort: true,
              },
            ],
          });
        assert.equal(uploadRes.status, 201);
        assert.equal(uploadRes.body.data.availableCount, 2);

        // Cross-device ownership check: Charlie cannot upload packages for Alice's device
        const spoofUpload = await request(app)
          .post("/api/v1/e2ee/mls/key-packages")
          .set("Cookie", charlie.cookies)
          .send({
            deviceId: "alice-android-1",
            packages: [
              {
                keyPackageRef: "kp-spoof-0001",
                keyPackage: b64("spoofed-key-package-blob"),
                ciphersuite: 1,
              },
            ],
          });
        assert.equal(spoofUpload.status, 403);

        // Stranger Charlie cannot claim Bob's KeyPackages
        const unauthClaim = await request(app)
          .post("/api/v1/e2ee/mls/key-packages/claim")
          .set("Cookie", charlie.cookies)
          .send({
            targetUserIds: [bobId],
            ciphersuite: 1,
          });
        assert.equal(unauthClaim.status, 403);

        // Two concurrent claims by Alice on Bob: only ONE receives the ephemeral package
        const [claim1, claim2] = await Promise.all([
          request(app)
            .post("/api/v1/e2ee/mls/key-packages/claim")
            .set("Cookie", alice.cookies)
            .send({ targetUserIds: [bobId], ciphersuite: 1 }),
          request(app)
            .post("/api/v1/e2ee/mls/key-packages/claim")
            .set("Cookie", alice.cookies)
            .send({ targetUserIds: [bobId], ciphersuite: 1 }),
        ]);
        assert.equal(claim1.status, 200);
        assert.equal(claim2.status, 200);
        const refs = [
          claim1.body.data.claimed[0].keyPackageRef,
          claim2.body.data.claimed[0].keyPackageRef,
        ].sort();
        assert.deepEqual(refs, ["kp-bob-ephem-0001", "kp-bob-last-0001"]);
      },
    );

    const canonicalDmId = [aliceId, bobId].sort().join(":");
    const mlsGroupId = b64("chatty-mls-group-alice-bob-001");

    await t.test(
      "4. Initialize MLS conversation, relay Commit with atomic epoch CAS, Welcome + sync, reject non-member",
      async () => {
        const initRes = await request(app)
          .post("/api/v1/e2ee/mls/conversations/init")
          .set("Cookie", alice.cookies)
          .send({
            conversationType: "dm",
            conversationId: canonicalDmId,
            mlsGroupId,
            senderDeviceId: "alice-android-1",
            ciphersuite: 1,
          });
        assert.equal(initRes.status, 201);
        assert.equal(initRes.body.data.conversation.epoch, 0);

        // Charlie (non-participant) cannot read conversation state
        const strangerGet = await request(app)
          .get(`/api/v1/e2ee/mls/conversations/dm/${canonicalDmId}`)
          .set("Cookie", charlie.cookies);
        assert.equal(strangerGet.status, 403);

        // Concurrent commits on epoch 0: one succeeds (epoch -> 1), stale one gets 409 Conflict
        const commitBody1 = {
          conversationType: "dm",
          conversationId: canonicalDmId,
          mlsGroupId,
          messageType: "commit",
          protocolVersion: "mls-v3",
          epoch: 0,
          senderDeviceId: "alice-android-1",
          payload: b64("opaque-rfc9420-commit-epoch-0-to-1"),
          clientId: "commit-1",
          welcomes: [
            {
              targetUserId: bobId,
              targetDeviceId: "bob-android-1",
              payload: b64("opaque-rfc9420-welcome-for-bob-android"),
              keyPackageRef: "kp-bob-ephem-0001",
            },
          ],
        };
        const commitBody2 = {
          ...commitBody1,
          clientId: "commit-stale-race",
          welcomes: [],
        };

        const [r1, r2] = await Promise.all([
          request(app)
            .post("/api/v1/e2ee/mls/messages/relay")
            .set("Cookie", alice.cookies)
            .send(commitBody1),
          request(app)
            .post("/api/v1/e2ee/mls/messages/relay")
            .set("Cookie", alice.cookies)
            .send(commitBody2),
        ]);

        const statuses = [r1.status, r2.status].sort();
        assert.deepEqual(statuses, [201, 409]);

        // Idempotent retry of the winning commit returns 200 duplicate without epoch corruption
        const winningBody = r1.status === 201 ? commitBody1 : commitBody2;
        const retryRes = await request(app)
          .post("/api/v1/e2ee/mls/messages/relay")
          .set("Cookie", alice.cookies)
          .send(winningBody);
        assert.equal(retryRes.status, 200);
        assert.equal(retryRes.body.data.isDuplicate, true);

        // Future epoch application message is rejected (409)
        const badApp = await request(app)
          .post("/api/v1/e2ee/mls/messages/relay")
          .set("Cookie", alice.cookies)
          .send({
            conversationType: "dm",
            conversationId: canonicalDmId,
            mlsGroupId,
            messageType: "application",
            epoch: 99,
            senderDeviceId: "alice-android-1",
            payload: b64("opaque-app-future-epoch"),
          });
        assert.equal(badApp.status, 409);

        // Valid epoch 1 application message succeeds
        const goodApp = await request(app)
          .post("/api/v1/e2ee/mls/messages/relay")
          .set("Cookie", alice.cookies)
          .send({
            conversationType: "dm",
            conversationId: canonicalDmId,
            mlsGroupId,
            messageType: "application",
            epoch: 1,
            senderDeviceId: "alice-android-1",
            payload: b64("opaque-rfc9420-private-message-epoch-1"),
            clientId: "app-msg-1",
          });
        assert.equal(goodApp.status, 201);

        // Verify Bob lists and acknowledges his pending Welcome if commitBody1 won epoch 0
        const welcomesRes = await request(app)
          .get("/api/v1/e2ee/mls/welcomes?deviceId=bob-android-1")
          .set("Cookie", bob.cookies);
        assert.equal(welcomesRes.status, 200);
        if (welcomesRes.body.data.welcomes.length > 0) {
          const wId = welcomesRes.body.data.welcomes[0].welcomeId;
          const ackRes = await request(app)
            .post(`/api/v1/e2ee/mls/welcomes/${wId}/ack`)
            .set("Cookie", bob.cookies)
            .send({ deviceId: "bob-android-1" });
          assert.equal(ackRes.status, 200);
          assert.equal(ackRes.body.data.acked, true);
        }

        // Bob syncs handshake events cleanly
        const syncRes = await request(app)
          .get(
            `/api/v1/e2ee/mls/conversations/${encodeURIComponent(mlsGroupId)}/sync?deviceId=bob-android-1&afterEpoch=0`,
          )
          .set("Cookie", bob.cookies);
        assert.equal(syncRes.status, 200);
        assert.equal(syncRes.body.data.currentEpoch, 1);
        assert.ok(syncRes.body.data.events.length >= 1);
      },
    );

    await t.test(
      "5. Revoking a device invalidates its KeyPackages and blocks future MLS operations",
      async () => {
        const revokeRes = await request(app)
          .delete("/api/v1/e2ee/devices/bob-android-1")
          .set("Cookie", bob.cookies);
        assert.equal(revokeRes.status, 200);

        const countRes = await request(app)
          .get("/api/v1/e2ee/mls/key-packages/count?deviceId=bob-android-1")
          .set("Cookie", bob.cookies);
        assert.equal(countRes.status, 403);

        const claimRes = await request(app)
          .post("/api/v1/e2ee/mls/key-packages/claim")
          .set("Cookie", alice.cookies)
          .send({ targetUserIds: [bobId], ciphersuite: 1 });
        assert.equal(claimRes.status, 200);
        assert.equal(claimRes.body.data.claimedCount, 0);

        const db = mongoose.connection.db;
        const kpDocs = await db.collection("mlskeypackages").find({}).toArray();
        const convDocs = await db.collection("mlsconversations").find({}).toArray();
        for (const doc of [...kpDocs, ...convDocs]) {
          assert.equal(doc.privateKey, undefined);
          assert.equal(doc.epochSecret, undefined);
        }
      },
    );

    await t.test(
      "6. Group MLS init, Socket.IO commit/message delivery, and non-member authorization",
      async () => {
        const group = await Group.create({
          name: "MLS Prep Group",
          owner: alice.user._id,
          members: [
            { userId: alice.user._id, role: "admin" },
            { userId: bob.user._id, role: "member" },
          ],
        });
        const gid = String(group._id);
        const mlsGroupId = b64(`chatty-mls-group-${gid}`);

        const initRes = await request(app)
          .post("/api/v1/e2ee/mls/conversations/init")
          .set("Cookie", alice.cookies)
          .send({
            conversationType: "group",
            conversationId: gid,
            mlsGroupId,
            senderDeviceId: "alice-android-1",
            ciphersuite: 1,
          });
        assert.equal(initRes.status, 201);

        // Stranger Charlie is NOT a group member -> rejected with 403
        const charlieRes = await request(app)
          .get(`/api/v1/e2ee/mls/conversations/group/${gid}`)
          .set("Cookie", charlie.cookies);
        assert.equal(charlieRes.status, 403);

        // Bob receives real-time Socket.IO e2ee:mls:commit event
        const commitEvPromise = new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Timed out waiting for e2ee:mls:commit")),
            4000,
          );
          const handler = (ev) => {
            if (ev?.mlsGroupId === mlsGroupId && ev?.messageType === "commit") {
              clearTimeout(timer);
              bob.socket.off("e2ee:mls:commit", handler);
              resolve(ev);
            }
          };
          bob.socket.on("e2ee:mls:commit", handler);
        });

        const commitRes = await request(app)
          .post("/api/v1/e2ee/mls/messages/relay")
          .set("Cookie", alice.cookies)
          .send({
            conversationType: "group",
            conversationId: gid,
            mlsGroupId,
            messageType: "commit",
            protocolVersion: "mls-v3",
            epoch: 0,
            senderDeviceId: "alice-android-1",
            payload: b64("opaque-rfc9420-group-commit-0-to-1"),
            clientId: `group-commit-${gid}`,
          });
        assert.equal(commitRes.status, 201);
        assert.equal(commitRes.body.data.epoch, 1);

        const socketEv = await commitEvPromise;
        assert.equal(socketEv.epoch, 1);
        assert.equal(socketEv.protocolVersion, "mls-v3");
      },
    );

    await t.test(
      "7. Device key rotation increments keyVersion and keeps sibling device untouched",
      async () => {
        const rotatedPub = await createPublicJwk();
        const rotRes = await request(app)
          .post("/api/v1/e2ee/devices/rotate")
          .set("Cookie", alice.cookies)
          .send({
            deviceId: "alice-web-1",
            newPublicKey: rotatedPub,
            mlsSignatureKey: b64("alice-web-sig-pub-2"),
            mlsCiphersuite: 1,
          });
        assert.equal(rotRes.status, 200);
        assert.equal(rotRes.body.data.rotated, true);
        assert.equal(rotRes.body.data.keyVersion, 2);

        const listRes = await request(app)
          .get("/api/v1/e2ee/devices")
          .set("Cookie", alice.cookies);
        const android = listRes.body.data.devices.find(
          (d) => d.deviceId === "alice-android-1",
        );
        const web = listRes.body.data.devices.find(
          (d) => d.deviceId === "alice-web-1",
        );
        assert.equal(android.keyVersion, 1);
        assert.equal(web.keyVersion, 2);
        assert.equal(web.publicKey.x, rotatedPub.x);
      },
    );
  } finally {
    for (const s of Object.values(users.allSessions || {})) {
      try {
        s?.socket?.disconnect?.();
      } catch {
        // ignore
      }
    }
    await teardownTestEnvironment();
  }
});
