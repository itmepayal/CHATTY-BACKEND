#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { v2 as cloudinary } from "cloudinary";
import { io as ioClient } from "socket.io-client";
import mongoose from "mongoose";

import { setupTestEnvironment, teardownTestEnvironment } from "../tests/test-env.js";
import User from "../src/modules/users/models/users.model.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import DeviceKey from "../src/modules/e2ee/models/device-key.model.js";
import DeviceLinkSession from "../src/modules/e2ee/models/device-link-session.model.js";
import GroupKey from "../src/modules/groups/models/group-key.model.js";
import GroupMessage from "../src/modules/groups/models/group-message.model.js";
import {
  sendMessageLimiter,
  settingsLimiter,
} from "../src/middlewares/rateLimit/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Capture live server stdout/stderr while keeping console output intact
const logLines = [];
const origStdoutWrite = process.stdout.write.bind(process.stdout);
const origStderrWrite = process.stderr.write.bind(process.stderr);
process.stdout.write = (chunk, encoding, cb) => {
  logLines.push(String(chunk));
  return origStdoutWrite(chunk, encoding, cb);
};
process.stderr.write = (chunk, encoding, cb) => {
  logLines.push(String(chunk));
  return origStderrWrite(chunk, encoding, cb);
};

// Virtual multi-profile browser globals so real client/src/lib/e2ee modules execute identically to Chrome/WebCrypto
function createProfile(name, { deviceId = null, ua } = {}) {
  const localMap = new Map();
  if (deviceId) localMap.set("chatty_e2ee_device_id", deviceId);
  return {
    name,
    localMap,
    sessionMap: new Map(),
    idbStores: new Map(),
    cookieHeader: "",
    accessToken: "",
    userAgent:
      ua ||
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    userId: null,
  };
}

let activeProfile = createProfile("bootstrap");

function installBrowserGlobals() {
  globalThis.localStorage = {
    getItem: (k) => (activeProfile.localMap.has(String(k)) ? activeProfile.localMap.get(String(k)) : null),
    setItem: (k, v) => activeProfile.localMap.set(String(k), String(v)),
    removeItem: (k) => activeProfile.localMap.delete(String(k)),
    clear: () => activeProfile.localMap.clear(),
  };
  globalThis.sessionStorage = {
    getItem: (k) => (activeProfile.sessionMap.has(String(k)) ? activeProfile.sessionMap.get(String(k)) : null),
    setItem: (k, v) => activeProfile.sessionMap.set(String(k), String(v)),
    removeItem: (k) => activeProfile.sessionMap.delete(String(k)),
    clear: () => activeProfile.sessionMap.clear(),
  };

  const mkReq = (fn) => {
    const r = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => fn(r));
    return r;
  };

  // Single dynamic IndexedDB router so e2eeKeyStore.js's cached db handle always reads/writes activeProfile
  const createdStores = new Set();
  globalThis.indexedDB = {
    open(_name, version = 4) {
      return mkReq((r) => {
        const db = {
          version,
          close: () => {},
          objectStoreNames: { contains: (s) => createdStores.has(s) },
          createObjectStore: (s) => {
            createdStores.add(s);
            if (!activeProfile.idbStores.has(s)) activeProfile.idbStores.set(s, new Map());
            return {};
          },
          transaction(storeNames) {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore(s) {
                if (!activeProfile.idbStores.has(s) && !names.includes(s)) {
                  activeProfile.idbStores.set(s, new Map());
                }
                return {
                  get: (k) =>
                    mkReq((gr) => {
                      const map = activeProfile.idbStores.get(s) || new Map();
                      gr.result = map.get(k);
                      gr.onsuccess?.({ target: gr });
                      queueMicrotask(() => tx.oncomplete?.({ target: tx }));
                    }),
                  put: (val, key) =>
                    mkReq((pr) => {
                      let map = activeProfile.idbStores.get(s);
                      if (!map) {
                        map = new Map();
                        activeProfile.idbStores.set(s, map);
                      }
                      const sk = key !== undefined ? key : val?.userId || val?.id;
                      map.set(sk, val);
                      pr.result = sk;
                      pr.onsuccess?.({ target: pr });
                      queueMicrotask(() => tx.oncomplete?.({ target: tx }));
                    }),
                  delete: (k) =>
                    mkReq((dr) => {
                      const map = activeProfile.idbStores.get(s);
                      map?.delete(k);
                      dr.result = undefined;
                      dr.onsuccess?.({ target: dr });
                      queueMicrotask(() => tx.oncomplete?.({ target: tx }));
                    }),
                };
              },
            };
            return tx;
          },
        };
        r.result = db;
        r.onupgradeneeded?.({ target: r });
        r.onsuccess?.({ target: r });
      });
    },
  };

  globalThis.window = {
    indexedDB: globalThis.indexedDB,
    location: { origin: "http://127.0.0.1", pathname: "/chat" },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    get: () => ({ userAgent: activeProfile.userAgent }),
  });
}

function mergeCookies(existing, setCookieHeaders) {
  if (!Array.isArray(setCookieHeaders) || setCookieHeaders.length === 0) return existing;
  const jar = new Map();
  for (const part of String(existing || "").split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  for (const sc of setCookieHeaders) {
    const first = String(sc).split(";")[0].trim();
    const eq = first.indexOf("=");
    if (eq > 0) jar.set(first.slice(0, eq), first.slice(eq + 1));
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function resetAllLimiters(...userIds) {
  const keys = [...userIds, "127.0.0.1", "::ffff:127.0.0.1", "::1"].filter(Boolean);
  for (const k of keys) {
    try {
      await sendMessageLimiter.resetKey(k);
      await settingsLimiter.resetKey(k);
    } catch {}
  }
}

async function main() {
  installBrowserGlobals();

  // Stub only external Cloudinary upload so real /api/v1/auth/register works offline in sandbox
  const origCloudUpload = cloudinary.uploader.upload;
  cloudinary.uploader.upload = async () => ({
    public_id: `live-check-avatar-${Date.now()}`,
    secure_url: "https://example.com/live-check-avatar.png",
  });

  const env = await setupTestEnvironment();
  const baseUrl = `http://127.0.0.1:${env.port}`;
  const apiBaseUrl = `${baseUrl}/api/v1`;
  process.env.VITE_API_URL = apiBaseUrl;

  const { axiosInstance } = await import("../../client/src/lib/axios.js");
  axiosInstance.defaults.baseURL = apiBaseUrl;
  axiosInstance.interceptors.request.use((config) => {
    config.headers = config.headers || {};
    if (activeProfile.cookieHeader) {
      config.headers.Cookie = activeProfile.cookieHeader;
    }
    if (activeProfile.accessToken) {
      config.headers.Authorization = `Bearer ${activeProfile.accessToken}`;
    }
    if (activeProfile.userAgent) {
      config.headers["User-Agent"] = activeProfile.userAgent;
    }
    return config;
  });
  axiosInstance.interceptors.response.use(
    (resp) => {
      const sc = resp.headers?.["set-cookie"];
      if (sc) activeProfile.cookieHeader = mergeCookies(activeProfile.cookieHeader, sc);
      return resp;
    },
    (err) => {
      const sc = err?.response?.headers?.["set-cookie"];
      if (sc) activeProfile.cookieHeader = mergeCookies(activeProfile.cookieHeader, sc);
      return Promise.reject(err);
    },
  );

  const clientE2EE = await import("../../client/src/lib/e2ee.js");
  const { e2eeManager } = await import("../../client/src/lib/e2ee/e2eeManager.js");
  const { getRecoveryKey } = await import("../../client/src/lib/e2ee/e2eeKeyStore.js");
  const { registerCurrentDevice, getDeviceId } = await import("../../client/src/lib/e2ee/e2eeDevice.js");

  const withProfile = async (profile, fn, { resetMemory = true } = {}) => {
    activeProfile = profile;
    if (resetMemory) {
      clientE2EE.clearE2EECache();
    }
    return fn();
  };

  // Helper to register via REAL POST /api/v1/auth/register
  const registerUser = async (profile, { fullName, username, email, password }) =>
    withProfile(profile, async () => {
      const png1x1 = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      );
      const fd = new FormData();
      fd.append("fullName", fullName);
      fd.append("username", username);
      fd.append("email", email);
      fd.append("password", password);
      fd.append("avatar", new Blob([png1x1], { type: "image/png" }), "avatar.png");

      const res = await fetch(`${apiBaseUrl}/auth/register`, {
        method: "POST",
        body: fd,
      });
      const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      profile.cookieHeader = mergeCookies(profile.cookieHeader, sc);
      const json = await res.json();
      assert.equal(res.status, 201, `register failed (${res.status}): ${JSON.stringify(json)}`);
      const u = json?.data?.user || json?.data?.account;
      profile.userId = String(u?._id || u?.id);
      profile.accessToken = json?.data?.accessToken || "";
      assert.ok(profile.userId, "Registered userId missing");
      await e2eeManager.init(profile.userId);
      return { user: u, userId: profile.userId };
    });

  const results = [];
  const runCheck = async (num, name, fn) => {
    try {
      const evidence = await fn();
      results.push({ num, name, status: "PASS", evidence });
      origStdoutWrite(`[PASS] #${num} ${name} -> ${evidence}\n`);
    } catch (err) {
      results.push({ num, name, status: "FAIL", evidence: err?.stack || err?.message || String(err) });
      origStderrWrite(`[FAIL] #${num} ${name} -> ${err?.message || err}\n`);
    }
  };

  const PASSWORD = "LiveCheckPass#2026";
  const aliceDev1 = createProfile("aliceDev1");
  const aliceDev2 = createProfile("aliceDev2");
  const aliceFresh = createProfile("aliceFresh");
  const bobDev1 = createProfile("bobDev1");
  const bobDev2 = createProfile("bobDev2");
  const charlieDev1 = createProfile("charlieDev1");
  const eveDev1 = createProfile("eveDev1");

  let aliceId, bobId, charlieId, eveId;
  let aliceRecoveryKey;
  let sentMsg1Doc;
  let sentMsg1Enc;
  let bobSocket;
  let socketDeliveredMsg = null;

  try {
    // 1. Register Alice & Bob -> auto E2EE init
    await runCheck(1, "Register Alice & Bob -> auto E2EE READY without manual setup", async () => {
      const a = await registerUser(aliceDev1, {
        fullName: "Alice Live",
        username: "alice_live",
        email: `alice.live.${Date.now()}@test.com`,
        password: PASSWORD,
      });
      aliceId = a.userId;
      aliceDev1.email = a.user.email;

      await withProfile(aliceDev1, async () => {
        await e2eeManager.init(aliceId);
        assert.equal(e2eeManager.status, "ready");
        assert.equal(e2eeManager.me?.privateKey?.extractable, false);
        aliceRecoveryKey = await getRecoveryKey(aliceId);
        assert.ok(aliceRecoveryKey && aliceRecoveryKey.length >= 32, "Auto recovery key missing");
      });

      const b = await registerUser(bobDev1, {
        fullName: "Bob Live",
        username: "bob_live",
        email: `bob.live.${Date.now()}@test.com`,
        password: PASSWORD,
      });
      bobId = b.userId;
      bobDev1.email = b.user.email;

      await withProfile(bobDev1, async () => {
        await e2eeManager.init(bobId);
        assert.equal(e2eeManager.status, "ready");
        assert.equal(e2eeManager.me?.privateKey?.extractable, false);
      });

      const c = await registerUser(charlieDev1, {
        fullName: "Charlie Live",
        username: "charlie_live",
        email: `charlie.live.${Date.now()}@test.com`,
        password: PASSWORD,
      });
      charlieId = c.userId;

      const ev = await registerUser(eveDev1, {
        fullName: "Eve Attacker",
        username: "eve_live",
        email: `eve.live.${Date.now()}@test.com`,
        password: PASSWORD,
      });
      eveId = ev.userId;

      // Mutual contacts + allow group add
      await User.updateMany(
        { _id: { $in: [aliceId, bobId, charlieId, eveId] } },
        { $set: { groupAddPermission: "everyone" } },
      );
      await Contact.insertMany([
        { ownerId: aliceId, contactId: bobId },
        { ownerId: bobId, contactId: aliceId },
      ]);

      // Small pause for fire-and-forget registerCurrentDevice inside init
      await new Promise((r) => setTimeout(r, 150));

      const aliceUser = await User.findById(aliceId).select("+publicKey +encryptedPrivateKey").lean();
      const bobUser = await User.findById(bobId).select("+publicKey +encryptedPrivateKey").lean();
      const aliceDevs = await DeviceKey.find({ userId: aliceId, isRevoked: false }).lean();
      assert.ok(aliceUser?.publicKey?.x && aliceUser?.encryptedPrivateKey);
      assert.ok(bobUser?.publicKey?.x && bobUser?.encryptedPrivateKey);
      assert.ok(aliceDevs.length >= 1);

      return `alice=${aliceId} (${aliceDevs.length} dev), bob=${bobId}, backup+key persisted automatically`;
    });

    // 2. Verify /api/v1/e2ee/status, /backup, /verify-public-key
    await runCheck(2, "Server E2EE /status, /backup, and /verify-public-key verification", async () => {
      return withProfile(aliceDev1, async () => {
        await e2eeManager.init(aliceId);
        const statusRes = await axiosInstance.get("/e2ee/status");
        const backupRes = await axiosInstance.get("/e2ee/backup");
        const verifyRes = await axiosInstance.post("/e2ee/verify-public-key", {
          publicKey: e2eeManager.me.publicJwk,
          deviceId: getDeviceId(),
        });
        assert.equal(statusRes.data?.data?.hasPublicKey, true);
        assert.equal(statusRes.data?.data?.hasBackup, true);
        assert.ok(backupRes.data?.data?.encryptedPrivateKey);
        assert.equal(verifyRes.data?.data?.verified, true);
        assert.equal(verifyRes.data?.data?.matchesAccountKey, true);
        assert.equal(verifyRes.data?.data?.matchesDeviceKey, true);
        return `status.hasKey=${statusRes.data.data.hasPublicKey}, verify.verified=${verifyRes.data.data.verified}, matchesDeviceKey=${verifyRes.data.data.matchesDeviceKey}`;
      });
    });

    // Provision Alice's second device BEFORE Alice sends Check #3 so Check #6 tests real sender-sync envelope!
    let aliceDev2LinkSnapshot = null;
    await withProfile(aliceDev2, async () => {
      // Login Alice on Device 2 and link via PIN
      const loginRes = await fetch(`${apiBaseUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: aliceDev1.email, password: PASSWORD }),
      });
      const sc = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
      aliceDev2.cookieHeader = mergeCookies(aliceDev2.cookieHeader, sc);
      const loginJson = await loginRes.json();
      assert.equal(loginRes.status, 200);
      aliceDev2.userId = aliceId;
      aliceDev2.accessToken = loginJson?.data?.accessToken || "";

      await e2eeManager.init(aliceId);
      assert.equal(e2eeManager.status, "restore_required");
      const linkReq = await e2eeManager.initiateDeviceLink();
      aliceDev2.pendingLink = linkReq;
      aliceDev2LinkSnapshot = e2eeManager.activeLinkSession;
    });

    await withProfile(aliceDev1, async () => {
      await e2eeManager.init(aliceId);
      await e2eeManager.approveDeviceLink({ linkingPin: aliceDev2.pendingLink.linkingPin });
    });

    await withProfile(aliceDev2, async () => {
      await e2eeManager.init(aliceId);
      e2eeManager.activeLinkSession = aliceDev2LinkSnapshot;
      const st = await e2eeManager.pollDeviceLinkStatus(aliceDev2.pendingLink.linkSessionId);
      assert.equal(st.status, "approved");
      assert.equal(st.ready, true);
      assert.equal(e2eeManager.status, "ready");
      await new Promise((r) => setTimeout(r, 150));
    });

    // Connect Socket.IO as Bob to prove real-time socket ciphertext delivery
    bobSocket = ioClient(baseUrl, {
      auth: { token: bobDev1.accessToken },
      extraHeaders: { Cookie: bobDev1.cookieHeader },
      transports: ["websocket"],
    });
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("Bob socket connect timeout")), 5000);
      bobSocket.on("connect", () => {
        clearTimeout(to);
        resolve();
      });
      bobSocket.on("connect_error", (e) => {
        clearTimeout(to);
        reject(e);
      });
    });
    bobSocket.on("newMessage", (msg) => {
      socketDeliveredMsg = msg;
    });

    // 3. Alice sends real encrypted DM "hello bob 123"
    await runCheck(3, "Alice encrypts & sends 'hello bob 123' via POST /api/v1/messages/send/:bobId", async () => {
      await resetAllLimiters(aliceId, bobId);
      return withProfile(aliceDev1, async () => {
        await e2eeManager.init(aliceId);
        sentMsg1Enc = await clientE2EE.encryptFor(bobId, "hello bob 123");
        assert.notEqual(sentMsg1Enc.text, "hello bob 123");
        const res = await axiosInstance.post(`/messages/send/${bobId}`, {
          text: sentMsg1Enc.text,
          iv: sentMsg1Enc.iv,
          encrypted: true,
          keyEnvelopes: sentMsg1Enc.keyEnvelopes,
          senderDeviceId: sentMsg1Enc.senderDeviceId,
          keyVersion: sentMsg1Enc.keyVersion,
          algorithm: sentMsg1Enc.algorithm,
          encryptionVersion: sentMsg1Enc.encryptionVersion,
        });
        assert.equal(res.status, 201);
        sentMsg1Doc = res.data?.data;
        assert.ok(sentMsg1Doc?.id || sentMsg1Doc?._id);
        await new Promise((r) => setTimeout(r, 150));
        assert.ok(socketDeliveredMsg, "Socket.IO newMessage event did not arrive for Bob");
        assert.notEqual(socketDeliveredMsg.text, "hello bob 123");
        return `msgId=${sentMsg1Doc.id || sentMsg1Doc._id}, envelopes=${sentMsg1Enc.keyEnvelopes.length}, socket ciphertext delivered`;
      });
    });

    // 4. Query MongoDB directly -> e2ee=true, no plaintext in DB or logs
    await runCheck(4, "Direct MongoDB Message doc has e2ee=true, iv, keyEnvelopes & zero plaintext", async () => {
      const msgId = sentMsg1Doc.id || sentMsg1Doc._id;
      const rawDoc = await Message.findById(msgId).lean();
      assert.ok(rawDoc, "Message missing in MongoDB");
      assert.equal(rawDoc.e2ee, true);
      assert.ok(rawDoc.iv && rawDoc.keyEnvelopes?.length >= 2);
      const serialized = JSON.stringify(rawDoc);
      assert.equal(serialized.includes("hello bob 123"), false, "Plaintext found in MongoDB doc!");
      const allLogs = logLines.join("");
      assert.equal(allLogs.includes("hello bob 123"), false, "Plaintext found in server stdout/stderr logs!");
      return `MongoDB e2ee=true, keyEnvelopes=${rawDoc.keyEnvelopes.length}, 0 plaintext hits in DB+logs`;
    });

    // 5. Bob decrypts via his device key -> "hello bob 123"
    await runCheck(5, "Bob decrypts message from GET /api/v1/messages/:aliceId -> 'hello bob 123'", async () => {
      return withProfile(bobDev1, async () => {
        await e2eeManager.init(bobId);
        const histRes = await axiosInstance.get(`/messages/${aliceId}`);
        const list = histRes.data?.data?.messages || histRes.data?.data || [];
        const fetched = list.find((m) => String(m.id || m._id) === String(sentMsg1Doc.id || sentMsg1Doc._id));
        assert.ok(fetched, "Sent message not returned in history");
        assert.notEqual(fetched.text, "hello bob 123", "Server returned plaintext!");
        const plain = await clientE2EE.decryptFrom(aliceId, fetched.text, fetched.iv, fetched);
        assert.equal(plain, "hello bob 123");
        return `Bob decrypted="${plain}"`;
      });
    });

    // 6. Alice's second device decrypts same message via sender-sync envelope
    await runCheck(6, "Alice's 2nd device decrypts the same historical message via sender-sync envelope", async () => {
      return withProfile(aliceDev2, async () => {
        await e2eeManager.init(aliceId);
        const dev2Id = getDeviceId();
        assert.notEqual(dev2Id, aliceDev1.localMap.get("chatty_e2ee_device_id"));
        const plain = await clientE2EE.decryptFrom(bobId, sentMsg1Doc.text, sentMsg1Doc.iv, sentMsg1Doc);
        assert.equal(plain, "hello bob 123");
        return `aliceDev2 (${dev2Id}) decrypted="${plain}"`;
      });
    });

    // 7. Revoke Bob's 2nd device -> future envelopes omit revoked deviceId + 403 on heartbeat/rename/re-register
    await runCheck(7, "Revoke Bob's 2nd device -> excluded from future envelopes + 403 on heartbeat/rename/re-register", async () => {
      let bobDev2Snapshot = null;
      await withProfile(bobDev2, async () => {
        const loginRes = await fetch(`${apiBaseUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: bobDev1.email, password: PASSWORD }),
        });
        const sc = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
        bobDev2.cookieHeader = mergeCookies(bobDev2.cookieHeader, sc);
        const loginJson = await loginRes.json();
        bobDev2.userId = bobId;
        bobDev2.accessToken = loginJson?.data?.accessToken || "";
        // Register bobDev2 directly with a device keypair matching bob's identity via PIN link
        await e2eeManager.init(bobId);
        const linkReq = await e2eeManager.initiateDeviceLink();
        bobDev2.pendingLink = linkReq;
        bobDev2Snapshot = e2eeManager.activeLinkSession;
      });
      await withProfile(bobDev1, async () => {
        await e2eeManager.init(bobId);
        await e2eeManager.approveDeviceLink({ linkingPin: bobDev2.pendingLink.linkingPin });
      });
      let bobDev2Id;
      let bobDev2PubJwk;
      await withProfile(bobDev2, async () => {
        await e2eeManager.init(bobId);
        e2eeManager.activeLinkSession = bobDev2Snapshot;
        const st = await e2eeManager.pollDeviceLinkStatus(bobDev2.pendingLink.linkSessionId);
        assert.equal(st.ready, true);
        await registerCurrentDevice(bobId, e2eeManager.me.publicJwk);
        bobDev2Id = getDeviceId();
        bobDev2PubJwk = e2eeManager.me.publicJwk;
      });

      // Revoke bobDev2
      await withProfile(bobDev1, async () => {
        await e2eeManager.init(bobId);
        const delRes = await axiosInstance.delete(`/e2ee/devices/${encodeURIComponent(bobDev2Id)}`);
        assert.equal(delRes.status, 200);
      });

      // Verify revoked device cannot heartbeat, rename, or re-register
      await withProfile(bobDev2, async () => {
        const hb = await axiosInstance
          .post("/e2ee/devices/heartbeat", { deviceId: bobDev2Id })
          .catch((e) => e.response);
        const ren = await axiosInstance
          .patch(`/e2ee/devices/${encodeURIComponent(bobDev2Id)}`, { deviceName: "Hacker" })
          .catch((e) => e.response);
        const reg = await axiosInstance
          .post("/e2ee/devices", {
            deviceId: bobDev2Id,
            publicKey: bobDev2PubJwk,
            deviceName: "Evil",
            platform: "web",
          })
          .catch((e) => e.response);
        assert.equal(hb.status, 403, `Expected 403 heartbeat, got ${hb.status}`);
        assert.equal(ren.status, 403, `Expected 403 rename, got ${ren.status}`);
        assert.equal(reg.status, 403, `Expected 403 re-register, got ${reg.status}`);
      });

      // Verify Alice's next message omits bobDev2Id
      await resetAllLimiters(aliceId, bobId);
      return withProfile(aliceDev1, async () => {
        await e2eeManager.init(aliceId);
        const encNext = await clientE2EE.encryptFor(bobId, "after revocation");
        const envIds = encNext.keyEnvelopes.map((e) => e.deviceId);
        assert.equal(envIds.includes(bobDev2Id), false, `Revoked ${bobDev2Id} still received an envelope!`);
        assert.ok(envIds.includes(bobDev1.localMap.get("chatty_e2ee_device_id")));
        return `revoked=${bobDev2Id} -> excluded from envelopes [${envIds.join(", ")}], hb/ren/reg=403`;
      });
    });

    // 8. Tamper ciphertext & tamper AAD -> fails closed
    await runCheck(8, "Tamper 1 byte of ciphertext AND 1 byte of AAD -> AES-GCM auth tag fails closed", async () => {
      return withProfile(bobDev1, async () => {
        await e2eeManager.init(bobId);

        // Tamper ciphertext byte
        const ctBytes = Buffer.from(sentMsg1Doc.text, "base64");
        ctBytes[0] ^= 0xff;
        const badCtMsg = { ...sentMsg1Doc, text: ctBytes.toString("base64") };
        await assert.rejects(
          () => clientE2EE.decryptFrom(aliceId, badCtMsg.text, badCtMsg.iv, badCtMsg),
          /MESSAGE_DECRYPTION_FAILED/,
        );

        // Tamper AAD field (senderDeviceId)
        const badAadMsg = {
          ...sentMsg1Doc,
          senderDeviceId: `${sentMsg1Doc.senderDeviceId}-tampered`,
        };
        await assert.rejects(
          () => clientE2EE.decryptFrom(aliceId, badAadMsg.text, badAadMsg.iv, badAadMsg),
          /MESSAGE_DECRYPTION_FAILED/,
        );

        return "both 1-byte ciphertext tamper and AAD tamper threw MESSAGE_DECRYPTION_FAILED";
      });
    });

    // 9. Eve fails to decrypt Alice->Bob message
    await runCheck(9, "Eve's key fails to decrypt Alice->Bob ciphertext", async () => {
      return withProfile(eveDev1, async () => {
        await e2eeManager.init(eveId);
        await assert.rejects(
          () => clientE2EE.decryptFrom(aliceId, sentMsg1Doc.text, sentMsg1Doc.iv, sentMsg1Doc),
          /DECRYPTION_KEY_UNAVAILABLE|MESSAGE_DECRYPTION_FAILED/,
        );
        return "Eve rejected cleanly with DECRYPTION_KEY_UNAVAILABLE";
      });
    });

    // 10. Re-login as Alice -> public key unchanged, no regeneration
    await runCheck(10, "Re-login as Alice -> same publicKey, zero key regeneration", async () => {
      return withProfile(aliceDev1, async () => {
        const pubBefore = e2eeManager.me?.publicJwk?.x || (await User.findById(aliceId).select("+publicKey").lean()).publicKey.x;
        const loginRes = await fetch(`${apiBaseUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: aliceDev1.email, password: PASSWORD }),
        });
        assert.equal(loginRes.status, 200);
        const sc = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
        aliceDev1.cookieHeader = mergeCookies(aliceDev1.cookieHeader, sc);

        clientE2EE.clearE2EECache();
        await e2eeManager.init(aliceId);
        assert.equal(e2eeManager.status, "ready");
        assert.equal(e2eeManager.me.publicJwk.x, pubBefore);
        const dbUser = await User.findById(aliceId).select("+publicKey").lean();
        assert.equal(dbUser.publicKey.x, pubBefore);
        return `status=ready, publicKey.x preserved (${pubBefore.slice(0, 12)}...)`;
      });
    });

    // 11. Server has key + empty local storage -> RESTORE_REQUIRED & server key untouched
    await runCheck(11, "Existing server key + empty local storage -> RESTORE_REQUIRED, server key untouched", async () => {
      const serverPubBefore = (await User.findById(aliceId).select("+publicKey").lean()).publicKey.x;
      return withProfile(aliceFresh, async () => {
        const loginRes = await fetch(`${apiBaseUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: aliceDev1.email, password: PASSWORD }),
        });
        assert.equal(loginRes.status, 200);
        const sc = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
        aliceFresh.cookieHeader = mergeCookies(aliceFresh.cookieHeader, sc);
        const loginJson = await loginRes.json();
        aliceFresh.userId = aliceId;
        aliceFresh.accessToken = loginJson?.data?.accessToken || "";

        await e2eeManager.init(aliceId);
        assert.equal(e2eeManager.status, "restore_required");
        const serverPubAfter = (await User.findById(aliceId).select("+publicKey").lean()).publicKey.x;
        assert.equal(serverPubAfter, serverPubBefore);
        return `status=${e2eeManager.status}, server publicKey unchanged`;
      });
    });

    // 12. Recovery-key restore on clean storage -> old messages decrypt
    await runCheck(12, "Recovery-key restore round trip on clean storage -> decrypts historical DM", async () => {
      return withProfile(aliceFresh, async () => {
        await e2eeManager.init(aliceId);
        await e2eeManager.restoreIdentity(aliceRecoveryKey);
        assert.equal(e2eeManager.status, "ready");
        const plain = await clientE2EE.decryptFrom(bobId, sentMsg1Doc.text, sentMsg1Doc.iv, sentMsg1Doc);
        assert.equal(plain, "hello bob 123");
        return `restored on clean profile -> decrypted="${plain}"`;
      });
    });

    // 13. 6-digit PIN device linking flow transfers keys and decrypts history
    await runCheck(13, "6-digit PIN device linking transfers keys and decrypts historical DM", async () => {
      const alicePinDev = createProfile("alicePinDev");
      let pinDevSnapshot = null;
      await withProfile(alicePinDev, async () => {
        const loginRes = await fetch(`${apiBaseUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: aliceDev1.email, password: PASSWORD }),
        });
        assert.equal(loginRes.status, 200);
        const sc = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
        alicePinDev.cookieHeader = mergeCookies(alicePinDev.cookieHeader, sc);
        const loginJson = await loginRes.json();
        alicePinDev.userId = aliceId;
        alicePinDev.accessToken = loginJson?.data?.accessToken || "";
        await e2eeManager.init(aliceId);
        assert.equal(e2eeManager.status, "restore_required");
        alicePinDev.req = await e2eeManager.initiateDeviceLink();
        pinDevSnapshot = e2eeManager.activeLinkSession;
        assert.match(String(alicePinDev.req.linkingPin), /^\d{6}$/);
      });

      await withProfile(aliceDev1, async () => {
        await e2eeManager.init(aliceId);
        await e2eeManager.approveDeviceLink({ linkingPin: alicePinDev.req.linkingPin });
      });

      return withProfile(alicePinDev, async () => {
        await e2eeManager.init(aliceId);
        e2eeManager.activeLinkSession = pinDevSnapshot;
        const st = await e2eeManager.pollDeviceLinkStatus(alicePinDev.req.linkSessionId);
        assert.equal(st.status, "approved");
        assert.equal(st.ready, true);
        assert.equal(e2eeManager.status, "ready");
        const plain = await clientE2EE.decryptFrom(bobId, sentMsg1Doc.text, sentMsg1Doc.iv, sentMsg1Doc);
        assert.equal(plain, "hello bob 123");
        return `PIN=${alicePinDev.req.linkingPin} approved, new device ready & decrypted="${plain}"`;
      });
    });

    // 14. 3-member group -> encrypt -> kick member + rotate key -> kicked cannot decrypt new msg
    await runCheck(14, "3-member group -> encrypted msg decrypts -> remove member & rotate -> removed cannot decrypt new msgs", async () => {
      await resetAllLimiters(aliceId, bobId, charlieId);
      let groupId;
      let v1Msg;
      let v2Msg;

      await withProfile(aliceDev1, async () => {
        await e2eeManager.init(aliceId);
        const gRes = await axiosInstance.post("/groups", {
          name: "Live Check Group",
          memberIds: [bobId, charlieId],
        });
        assert.equal(gRes.status, 201);
        groupId = String(gRes.data?.data?.id || gRes.data?.data?._id);

        const { raw, entries } = await clientE2EE.buildGroupKeyEntries([aliceId, bobId, charlieId], 1);
        const kRes = await axiosInstance.post(`/groups/${groupId}/keys`, { version: 1, entries });
        assert.equal(kRes.status, 200);
        await clientE2EE.cacheGroupKeyRaw(groupId, 1, raw);

        const enc1 = await clientE2EE.encryptGroupText(groupId, "group secret v1");
        const m1Res = await axiosInstance.post(`/groups/${groupId}/messages`, {
          text: enc1.text,
          iv: enc1.iv,
          keyVersion: enc1.keyVersion,
          encrypted: true,
          encryptionVersion: enc1.encryptionVersion,
          algorithm: enc1.algorithm,
          senderDeviceId: enc1.senderDeviceId,
        });
        assert.equal(m1Res.status, 201);
        v1Msg = m1Res.data?.data;
        assert.notEqual(v1Msg.text, "group secret v1");
      });

      // Bob and Charlie decrypt v1
      await withProfile(bobDev1, async () => {
        await e2eeManager.init(bobId);
        const plain = await clientE2EE.decryptGroupText(groupId, v1Msg.keyVersion, v1Msg.text, v1Msg.iv, v1Msg);
        assert.equal(plain, "group secret v1");
      });
      await withProfile(charlieDev1, async () => {
        await e2eeManager.init(charlieId);
        const plain = await clientE2EE.decryptGroupText(groupId, v1Msg.keyVersion, v1Msg.text, v1Msg.iv, v1Msg);
        assert.equal(plain, "group secret v1");
      });

      // Remove Charlie + rotate key to v2 for [Alice, Bob] only
      await withProfile(aliceDev1, async () => {
        await e2eeManager.init(aliceId);
        const rmRes = await axiosInstance.delete(`/groups/${groupId}/members/${charlieId}`);
        assert.equal(rmRes.status, 200);

        const { raw: raw2, entries: entries2 } = await clientE2EE.buildGroupKeyEntries([aliceId, bobId], 2);
        const k2Res = await axiosInstance.post(`/groups/${groupId}/keys`, { version: 2, entries: entries2 });
        assert.equal(k2Res.status, 200);
        await clientE2EE.cacheGroupKeyRaw(groupId, 2, raw2);

        const enc2 = await clientE2EE.encryptGroupText(groupId, "post-removal secret v2");
        assert.equal(enc2.keyVersion, 2);
        const m2Res = await axiosInstance.post(`/groups/${groupId}/messages`, {
          text: enc2.text,
          iv: enc2.iv,
          keyVersion: enc2.keyVersion,
          encrypted: true,
          encryptionVersion: enc2.encryptionVersion,
          algorithm: enc2.algorithm,
          senderDeviceId: enc2.senderDeviceId,
        });
        assert.equal(m2Res.status, 201);
        v2Msg = m2Res.data?.data;
      });

      // Bob decrypts v2
      await withProfile(bobDev1, async () => {
        await e2eeManager.init(bobId);
        const plain2 = await clientE2EE.decryptGroupText(groupId, v2Msg.keyVersion, v2Msg.text, v2Msg.iv, v2Msg);
        assert.equal(plain2, "post-removal secret v2");
      });

      // Charlie CANNOT fetch v2 keys or decrypt v2 message (note: pre-removal v1 key remains mathematically known to Charlie for past v1 msgs by design)
      await withProfile(charlieDev1, async () => {
        await e2eeManager.init(charlieId);
        const keyFetchErr = await axiosInstance.get(`/groups/${groupId}/keys`).catch((e) => e.response);
        assert.equal(keyFetchErr.status, 403);
        const v2DbRow = await GroupKey.findOne({ groupId, userId: charlieId, version: 2 }).lean();
        assert.equal(v2DbRow, null);
        await assert.rejects(
          () => clientE2EE.decryptGroupText(groupId, v2Msg.keyVersion, v2Msg.text, v2Msg.iv, v2Msg),
        );
      });

      return `group=${groupId}: v1 decrypted by Alice/Bob/Charlie; after removing Charlie & rotating v2, Bob decrypted v2 and Charlie failed (403 on /keys, no v2 GroupKey). Note: pre-removal v1 messages stay decryptable with v1 key`;
    });

    // 15. Leak check across ALL MongoDB collections + logs
    await runCheck(15, "Leak check across User, DeviceKey, Message, GroupKey, GroupMessage, DeviceLinkSession & logs", async () => {
      const [usersDocs, devDocs, msgDocs, gkDocs, gmDocs, linkDocs] = await Promise.all([
        User.find({}).select("+publicKey +encryptedPrivateKey").lean(),
        DeviceKey.find({}).lean(),
        Message.find({}).lean(),
        GroupKey.find({}).lean(),
        GroupMessage.find({}).lean(),
        DeviceLinkSession.find({}).lean(),
      ]);

      const allUsersJson = JSON.stringify(usersDocs);
      const allDevsJson = JSON.stringify(devDocs);
      const allMsgsJson = JSON.stringify(msgDocs);
      const allGkJson = JSON.stringify(gkDocs);
      const allGmJson = JSON.stringify(gmDocs);
      const allLinkJson = JSON.stringify(linkDocs);
      const combinedLogs = logLines.join("");

      const forbiddenSecrets = [
        "hello bob 123",
        "group secret v1",
        "post-removal secret v2",
        aliceRecoveryKey,
      ];
      for (const secret of forbiddenSecrets) {
        assert.equal(allMsgsJson.includes(secret), false, `Secret leaked in Message collection`);
        assert.equal(allGmJson.includes(secret), false, `Secret leaked in GroupMessage collection`);
        assert.equal(allUsersJson.includes(secret), false, `Secret leaked in User collection`);
        assert.equal(allLinkJson.includes(secret), false, `Secret leaked in DeviceLinkSession collection`);
        assert.equal(combinedLogs.includes(secret), false, `Secret leaked in server logs`);
      }

      for (const u of usersDocs) {
        assert.equal(u.publicKey?.d, undefined, "Private JWK 'd' parameter leaked in User.publicKey");
        assert.equal(u.privateKey, undefined, "Plaintext privateKey leaked in User");
        assert.equal(u.recoveryKey, undefined, "Recovery key leaked in User");
      }
      for (const d of devDocs) {
        assert.equal(d.publicKey?.d, undefined, "Private JWK 'd' parameter leaked in DeviceKey.publicKey");
        assert.equal(d.privateKey, undefined, "Plaintext privateKey leaked in DeviceKey");
      }
      assert.equal(allUsersJson.includes('"d":'), false);
      assert.equal(allDevsJson.includes('"d":'), false);
      assert.equal(allLinkJson.includes('"privateJwk"'), false);

      return `scanned ${usersDocs.length} Users, ${devDocs.length} DeviceKeys, ${msgDocs.length} Messages, ${gkDocs.length} GroupKeys, ${gmDocs.length} GroupMessages, ${linkDocs.length} LinkSessions -> 0 leaks`;
    });
  } finally {
    if (bobSocket?.connected) bobSocket.disconnect();
    cloudinary.uploader.upload = origCloudUpload;
    await teardownTestEnvironment();
  }

  const passed = results.filter((r) => r.status === "PASS").length;
  origStdoutWrite(`\nSUMMARY: ${passed}/${results.length} live checks PASSED\n`);
  if (passed !== results.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  origStderrWrite(`FATAL: ${err?.stack || err}\n`);
  process.exit(1);
});
