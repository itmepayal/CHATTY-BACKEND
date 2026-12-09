import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import Session from "../src/modules/auth/models/session.model.js";
import User from "../src/modules/users/models/users.model.js";
import { clearGeolocationCache } from "../src/shared/utils/ip-geolocation.js";
import { clearReverseGeolocationCache } from "../src/shared/utils/reverse-geolocation.js";

describe("Session Device Metadata & IP Geolocation", () => {
  let env;
  let user;
  let geoServer;
  let geoPort;
  let geoCalls = [];
  let geoDelayMs = 0;
  let geoMode = "ok";
  let reverseServer;
  let reversePort;

  const resetGeoState = () => {
    geoCalls = [];
    geoDelayMs = 0;
    geoMode = "ok";
    clearGeolocationCache();
    clearReverseGeolocationCache();
  };

  before(async () => {
    env = await setupTestEnvironment();

    geoServer = http.createServer(async (req, res) => {
      const ip = decodeURIComponent((req.url || "/").replace(/^\/+/, "").split("?")[0]);
      geoCalls.push(ip);

      if (geoDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, geoDelayMs));
      }

      if (geoMode === "error") {
        res.writeHead(503, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ success: false, message: "Unavailable" }));
      }

      const db = {
        "1.1.1.1": {
          success: true,
          city: "San Francisco",
          region: "California",
          country: "United States",
        },
        "8.8.8.8": {
          success: true,
          city: "Chandigarh",
          region: "Chandigarh",
          country: "India",
        },
        "8.8.4.4": {
          success: true,
          city: "Bengaluru",
          region: "Karnataka",
          country: "India",
        },
        "2606:4700:4700::1111": {
          success: true,
          city: "Sydney",
          region: "New South Wales",
          country: "Australia",
        },
      };

      const record = db[ip];
      if (!record) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ success: false }));
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(record));
    });

    await new Promise((resolve) => {
      geoServer.listen(0, "127.0.0.1", () => {
        geoPort = geoServer.address().port;
        resolve();
      });
    });

    reverseServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        address: {
          city: "Chandigarh",
          state: "Chandigarh",
          country: "India",
        },
      }));
    });
    await new Promise((resolve) => {
      reverseServer.listen(0, "127.0.0.1", () => {
        reversePort = reverseServer.address().port;
        resolve();
      });
    });

    user = await User.create({
      fullName: "Session Metadata Tester",
      username: "session_meta_tester",
      email: "session-meta@test.com",
      password: "Password123!",
      role: "user",
      loginAlerts: false,
      avatar: { public_id: "av-meta", url: "https://example.com/av.png" },
    });
  });

  beforeEach(async () => {
    await Session.deleteMany({});
    resetGeoState();
    delete process.env.IP_GEOLOCATION_URL;
    delete process.env.IP_GEOLOCATION_ENABLED;
    delete process.env.IP_GEOLOCATION_TIMEOUT_MS;
    delete process.env.REVERSE_GEOCODING_URL;
  });

  after(async () => {
    delete process.env.IP_GEOLOCATION_URL;
    delete process.env.IP_GEOLOCATION_ENABLED;
    delete process.env.IP_GEOLOCATION_TIMEOUT_MS;
    if (geoServer) {
      await new Promise((resolve) => geoServer.close(resolve));
    }
    if (reverseServer) {
      await new Promise((resolve) => reverseServer.close(resolve));
    }
    await teardownTestEnvironment();
  });

  it("1-2. Stores Android & iOS structured metadata even with native User-Agent headers and ignores spoofed client IP/location", async () => {
    const androidLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .set("User-Agent", "okhttp/4.12.0")
      .send({
        email: user.email,
        password: "Password123!",
        ip: "1.1.1.1",
        location: "Spoofed, Location",
        device: {
          platform: "android",
          manufacturer: "Samsung",
          model: "Galaxy S23",
          deviceName: "Samsung <Galaxy> S23",
          osName: "Android",
          osVersion: "15",
          appVersion: "1.0.0",
          deviceType: "mobile",
          ip: "8.8.8.8",
          location: "Fake City, Fake Country",
        },
      });

    assert.equal(androidLogin.status, 200);
    const androidToken = androidLogin.body.data.token.accessToken;

    const iosLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .set("User-Agent", "Chatty/1 CFNetwork/1496 Darwin/23.5.0")
      .send({
        email: user.email,
        password: "Password123!",
        device: {
          platform: "ios",
          manufacturer: "Apple",
          model: "iPhone 15",
          deviceName: "iPhone 15",
          osName: "iOS",
          osVersion: "18.1",
          appVersion: "1.0.0",
          deviceType: "mobile",
        },
      });

    assert.equal(iosLogin.status, 200);

    const listRes = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${androidToken}`);

    assert.equal(listRes.status, 200);
    const sessions = listRes.body.data.sessions;
    assert.equal(sessions.length, 2);

    const androidSession = sessions.find((s) => s.platform === "android");
    assert.ok(androidSession);
    assert.equal(androidSession.current, true);
    assert.equal(androidSession.metadataAvailable, true);
    assert.equal(androidSession.device, "Samsung Galaxy S23");
    assert.equal(androidSession.deviceName, "Samsung Galaxy S23");
    assert.equal(androidSession.manufacturer, "Samsung");
    assert.equal(androidSession.model, "Galaxy S23");
    assert.equal(androidSession.os, "Android 15");
    assert.equal(androidSession.osVersion, "15");
    assert.equal(androidSession.appVersion, "1.0.0");
    assert.equal(androidSession.deviceType, "mobile");
    assert.equal(androidSession.browser, null);
    assert.equal(androidSession.location, "Location unavailable");
    assert.notEqual(androidSession.location, "Spoofed, Location");
    assert.notEqual(androidSession.location, "Fake City, Fake Country");

    const iosSession = sessions.find((s) => s.platform === "ios");
    assert.ok(iosSession);
    assert.equal(iosSession.current, false);
    assert.equal(iosSession.metadataAvailable, true);
    assert.equal(iosSession.device, "Apple iPhone 15");
    assert.equal(iosSession.manufacturer, "Apple");
    assert.equal(iosSession.model, "iPhone 15");
    assert.equal(iosSession.os, "iOS 18.1");
    assert.equal(iosSession.osVersion, "18.1");
    assert.equal(iosSession.appVersion, "1.0.0");
    assert.equal(iosSession.deviceType, "mobile");
    assert.equal(iosSession.browser, null);
  });

  it("updates only the authenticated current session and never returns precise coordinates", async () => {
    process.env.REVERSE_GEOCODING_URL = `http://127.0.0.1:${reversePort}/reverse`;
    const login = () =>
      request(env.app)
        .post("/api/v1/auth/login")
        .send({ email: user.email, password: "Password123!" });
    const firstLogin = await login();
    const secondLogin = await login();
    const firstToken = firstLogin.body.data.token.accessToken;
    const secondToken = secondLogin.body.data.token.accessToken;
    const firstSessionId = jwt.decode(firstToken).sessionId;
    const secondSessionId = jwt.decode(secondToken).sessionId;
    const payload = {
      latitude: 30.7333,
      longitude: 76.7794,
      accuracy: 25,
      source: "gps",
      permissionStatus: "granted",
      capturedAt: new Date().toISOString(),
      // Server intentionally ignores any client-supplied place names.
      city: "Spoofed City",
      sessionId: secondSessionId,
    };

    const unauthenticated = await request(env.app)
      .post("/api/v1/auth/sessions/location")
      .send(payload);
    assert.equal(unauthenticated.status, 401);

    const invalid = await request(env.app)
      .post("/api/v1/auth/sessions/location")
      .set("Authorization", `Bearer ${firstToken}`)
      .send({ ...payload, latitude: 91 });
    assert.equal(invalid.status, 400);

    const updated = await request(env.app)
      .post("/api/v1/auth/sessions/location")
      .set("Authorization", `Bearer ${firstToken}`)
      .send(payload);
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.location.location, "Chandigarh, India");
    assert.equal(updated.body.data.location.source, "gps");
    assert.equal("latitude" in updated.body.data.location, false);
    assert.equal("longitude" in updated.body.data.location, false);

    const firstRecord = await Session.findById(firstSessionId).lean();
    const secondRecord = await Session.findById(secondSessionId).lean();
    assert.equal(firstRecord.locationMetadata.latitude, 30.7333);
    assert.equal(firstRecord.locationMetadata.longitude, 76.7794);
    assert.equal(firstRecord.locationMetadata.resolvedLocation, "Chandigarh, India");
    assert.equal(secondRecord.locationMetadata, undefined);

    const listed = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${secondToken}`);
    assert.equal(listed.status, 200);
    const firstListed = listed.body.data.sessions.find((item) => item.id === firstSessionId);
    assert.equal(firstListed.location, "Chandigarh, India");
    assert.equal(firstListed.locationSource, "gps");
    assert.equal("latitude" in firstListed, false);
    assert.equal("longitude" in firstListed, false);
    assert.equal(listed.body.data.sessions.find((item) => item.id === secondSessionId).current, true);

    await Session.updateOne(
      { _id: firstSessionId },
      {
        $set: {
          location: "Place name by OpenStreetMap contributors",
          "locationMetadata.resolvedLocation": "Place name by OpenStreetMap contributors",
        },
      },
    );
    const staleLabelList = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${secondToken}`);
    const staleLabel = staleLabelList.body.data.sessions.find(
      (item) => item.id === firstSessionId,
    );
    assert.equal(staleLabel.location, "Location unavailable");
    assert.equal(staleLabel.locationSource, "unavailable");
  });

  it("3. Preserves device metadata and resolved location across token refresh and password change", async () => {
    process.env.IP_GEOLOCATION_URL = `http://127.0.0.1:${geoPort}/{ip}`;

    const loginRes = await request(env.app)
      .post("/api/v1/auth/login")
      .set("User-Agent", "okhttp/4.12.0")
      .set("X-Forwarded-For", "1.1.1.1")
      .send({
        email: user.email,
        password: "Password123!",
        device: {
          platform: "android",
          manufacturer: "Google",
          model: "Pixel 9",
          deviceName: "Google Pixel 9",
          osName: "Android",
          osVersion: "15",
          appVersion: "2.1.0",
          deviceType: "mobile",
        },
      });
    assert.equal(loginRes.status, 200);
    let tokens = loginRes.body.data.token;

    const refreshRes = await request(env.app)
      .post("/api/v1/auth/refresh")
      .set("User-Agent", "node-fetch/1.0")
      .send({ refreshToken: tokens.refreshToken });
    assert.equal(refreshRes.status, 200);
    tokens = refreshRes.body.data.token;

    const pwRes = await request(env.app)
      .patch("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${tokens.accessToken}`)
      .send({
        currentPassword: "Password123!",
        newPassword: "Password456!",
        confirmPassword: "Password456!",
      });
    assert.equal(pwRes.status, 200);
    tokens = pwRes.body.data.token;

    const listRes = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${tokens.accessToken}`);
    assert.equal(listRes.status, 200);
    const current = listRes.body.data.sessions.find((s) => s.current);
    assert.ok(current);
    assert.equal(current.device, "Google Pixel 9");
    assert.equal(current.manufacturer, "Google");
    assert.equal(current.model, "Pixel 9");
    assert.equal(current.os, "Android 15");
    assert.equal(current.appVersion, "2.1.0");
    assert.equal(current.location, "San Francisco, California, United States");

    // Restore original password for subsequent tests
    await request(env.app)
      .patch("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${tokens.accessToken}`)
      .send({
        currentPassword: "Password456!",
        newPassword: "Password123!",
        confirmPassword: "Password123!",
      });
  });

  it("4-7. Extracts public IPv4, ::ffff: IPv4, and IPv6 via trust proxy, caches lookups, and falls back for private IPs", async () => {
    process.env.IP_GEOLOCATION_URL = `http://127.0.0.1:${geoPort}/{ip}`;

    const pub1 = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "1.1.1.1")
      .send({
        email: user.email,
        password: "Password123!",
        device: { platform: "android", manufacturer: "OnePlus", model: "12", osName: "Android", osVersion: "14", deviceType: "mobile" },
      });
    assert.equal(pub1.status, 200);

    // Second login with exact same public IP must hit cache rather than calling provider again
    const pub1Cached = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "1.1.1.1")
      .send({
        email: user.email,
        password: "Password123!",
        device: { platform: "ios", manufacturer: "Apple", model: "iPhone 14", osName: "iOS", osVersion: "17.5", deviceType: "mobile" },
      });
    assert.equal(pub1Cached.status, 200);

    // Spoofed multi-hop X-Forwarded-For with trust proxy: 1 resolves rightmost trusted hop (10.0.0.1 -> private fallback)
    const spoofedMultiHop = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "8.8.4.4, 10.0.0.1")
      .send({
        email: user.email,
        password: "Password123!",
        device: { platform: "android", manufacturer: "Motorola", model: "Edge Spoof", osName: "Android", osVersion: "14", deviceType: "mobile" },
      });
    assert.equal(spoofedMultiHop.status, 200);

    // IPv4-mapped IPv6 address & deduplicated city/region ("Chandigarh, Chandigarh, India" -> "Chandigarh, India")
    const mappedV4 = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "::ffff:8.8.8.8")
      .send({
        email: user.email,
        password: "Password123!",
        device: { platform: "android", manufacturer: "Xiaomi", model: "14", osName: "Android", osVersion: "14", deviceType: "mobile" },
      });
    assert.equal(mappedV4.status, 200);

    // Public IPv6
    const pubV6 = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "2606:4700:4700::1111")
      .send({
        email: user.email,
        password: "Password123!",
        device: { platform: "ios", manufacturer: "Apple", model: "iPad Pro", osName: "iPadOS", osVersion: "18.0", deviceType: "tablet" },
      });
    assert.equal(pubV6.status, 200);

    // Private / loopback / CGNAT / emulator host IPs must NOT query provider
    for (const privateIp of ["127.0.0.1", "10.0.2.2", "192.168.1.55", "100.64.0.1", "fc00::1"]) {
      const res = await request(env.app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", privateIp)
        .send({
          email: user.email,
          password: "Password123!",
          device: { platform: "android", manufacturer: "Emulator", model: `Emu-${privateIp}`, osName: "Android", osVersion: "14", deviceType: "mobile" },
        });
      assert.equal(res.status, 200);
    }

    assert.deepEqual(geoCalls, ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]);

    const listRes = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${pub1.body.data.token.accessToken}`);
    assert.equal(listRes.status, 200);

    const sessions = listRes.body.data.sessions;
    assert.equal(
      sessions.find((s) => s.model === "12").location,
      "San Francisco, California, United States",
    );
    assert.equal(sessions.find((s) => s.model === "12").ipAddress, "1.1.1.x");
    assert.equal(
      sessions.find((s) => s.model === "Edge Spoof").location,
      "Location unavailable",
    );
    assert.equal(
      sessions.find((s) => s.model === "iPhone 14").location,
      "San Francisco, California, United States",
    );
    assert.equal(sessions.find((s) => s.model === "14").location, "Chandigarh, India");
    assert.equal(
      sessions.find((s) => s.model === "iPad Pro").location,
      "Sydney, New South Wales, Australia",
    );
    assert.equal(sessions.find((s) => s.model === "iPad Pro").ipAddress, "IPv6");

    for (const privateIp of ["127.0.0.1", "10.0.2.2", "192.168.1.55", "100.64.0.1", "fc00::1"]) {
      const s = sessions.find((item) => item.model === `Emu-${privateIp}`);
      assert.ok(s);
      assert.equal(s.location, "Location unavailable");
    }
  });

  it("8. Fails open without blocking login when geolocation provider errors or times out", async () => {
    process.env.IP_GEOLOCATION_URL = `http://127.0.0.1:${geoPort}/{ip}`;
    process.env.IP_GEOLOCATION_TIMEOUT_MS = "150";
    geoDelayMs = 400;

    const timeoutLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "8.8.4.4")
      .send({
        email: user.email,
        password: "Password123!",
        device: { platform: "android", manufacturer: "Sony", model: "Xperia", osName: "Android", osVersion: "14", deviceType: "mobile" },
      });
    assert.equal(timeoutLogin.status, 200);

    geoDelayMs = 0;
    geoMode = "error";
    clearGeolocationCache();

    const errorLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", "8.8.4.4")
      .send({
        email: user.email,
        password: "Password123!",
        device: { platform: "ios", manufacturer: "Apple", model: "iPhone SE", osName: "iOS", osVersion: "17", deviceType: "mobile" },
      });
    assert.equal(errorLogin.status, 200);

    const listRes = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${errorLogin.body.data.token.accessToken}`);
    assert.equal(listRes.status, 200);
    for (const s of listRes.body.data.sessions) {
      assert.equal(s.location, "Location unavailable");
    }
  });

  it("9-12. Handles legacy sessions safely, differentiates web/Android/iOS devices, and keeps revocations working", async () => {
    await Session.create({
      userId: user._id,
      device: {
        browser: "Unknown browser",
        os: "Unknown OS",
        deviceType: "desktop",
      },
      ip: "203.0.113.5",
      location: "Unknown Location",
    });

    const webLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .set(
        "User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36",
      )
      .send({ email: user.email, password: "Password123!" });
    assert.equal(webLogin.status, 200);

    const androidLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .set("User-Agent", "okhttp/4.12.0")
      .send({
        email: user.email,
        password: "Password123!",
        device: {
          platform: "android",
          manufacturer: "Samsung",
          model: "Galaxy S24",
          deviceName: "Samsung Galaxy S24",
          osName: "Android",
          osVersion: "15",
          deviceType: "mobile",
        },
      });
    assert.equal(androidLogin.status, 200);
    const androidToken = androidLogin.body.data.token.accessToken;

    const listRes = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${androidToken}`);
    assert.equal(listRes.status, 200);
    const sessions = listRes.body.data.sessions;
    assert.equal(sessions.length, 3);

    const legacy = sessions.find((s) => s.metadataAvailable === false);
    assert.ok(legacy);
    assert.equal(legacy.device, null);
    assert.equal(legacy.deviceName, null);
    assert.equal(legacy.browser, null);
    assert.equal(legacy.os, null);
    assert.equal(legacy.deviceType, null);
    assert.equal(legacy.location, "Location unavailable");

    const web = sessions.find((s) => s.platform === "web");
    assert.ok(web);
    assert.equal(web.metadataAvailable, true);
    assert.ok(web.browser.includes("Chrome"));
    assert.ok(web.os.includes("Windows"));

    const android = sessions.find((s) => s.current === true);
    assert.ok(android);
    assert.equal(android.device, "Samsung Galaxy S24");

    // Revoke single legacy session
    const revokeOne = await request(env.app)
      .delete(`/api/v1/auth/sessions/${legacy.id}`)
      .set("Authorization", `Bearer ${androidToken}`);
    assert.equal(revokeOne.status, 200);

    // Revoke others keeps Android current session
    const revokeOthers = await request(env.app)
      .post("/api/v1/auth/sessions/revoke-others")
      .set("Authorization", `Bearer ${androidToken}`);
    assert.equal(revokeOthers.status, 200);
    assert.equal(revokeOthers.body.data.revokedCount, 1);

    const finalList = await request(env.app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${androidToken}`);
    assert.equal(finalList.status, 200);
    assert.equal(finalList.body.data.sessions.length, 1);
    assert.equal(finalList.body.data.sessions[0].id, android.id);
  });
});
