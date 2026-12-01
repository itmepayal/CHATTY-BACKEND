import test from "node:test";
import assert from "node:assert/strict";
import cors from "cors";
import httpCorsOptions from "../src/config/http-cors.config.js";
import {
  ALLOWED_ORIGINS,
  buildAllowedOrigins,
  corsOriginValidator,
  isAllowedOrigin,
  normalizeOrigin,
  resetBlockedOriginLogState,
} from "../src/shared/constants/app.constants.js";
import { io } from "../src/infrastructure/socket/socket.js";

const preflight = (origin, path, method) =>
  new Promise((resolve, reject) => {
    const headers = new Map();
    const req = {
      method: "OPTIONS",
      url: path,
      headers: {
        ...(origin !== undefined ? { origin } : {}),
        "access-control-request-method": method,
        "access-control-request-headers":
          "content-type,authorization,x-chat-unlock-token,x-source-chat-id",
      },
    };
    const res = {
      statusCode: 200,
      setHeader: (name, value) => headers.set(name.toLowerCase(), value),
      getHeader: (name) => headers.get(name.toLowerCase()),
      end() {
        resolve({ status: this.statusCode, headers });
      },
    };
    try {
      cors(httpCorsOptions)(req, res, reject);
    } catch (error) {
      reject(error);
    }
  });

test("AI extraction preflight permits the source chat header with credentialed local origins", async () => {
  const paths = [
    ["/api/v1/ai/extract-tasks", "POST"],
    ["/api/v1/ai/usage", "GET"],
    ["/api/v1/ai/memory", "GET"],
    ["/api/v1/ai/memory/settings", "PATCH"],
    ["/api/v1/ai/memory/export", "GET"],
    ["/api/v1/ai/memory/items", "POST"],
  ];
  for (const origin of ["http://localhost:5173", "http://127.0.0.1:5173"]) {
    for (const [path, method] of paths) {
      const response = await preflight(origin, path, method);
      assert.equal(response.status, 204);
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      assert.equal(response.headers.get("access-control-allow-credentials"), "true");
      for (const header of [
        "authorization",
        "x-chat-unlock-token",
        "x-source-chat-id",
      ]) {
        assert.match(
          response.headers.get("access-control-allow-headers"),
          new RegExp(header, "i"),
        );
      }
      assert.match(response.headers.get("access-control-allow-methods"), /OPTIONS/);
    }
  }
});

test("normalizeOrigin rejects wildcards, paths, queries and normalizes trailing slashes", () => {
  assert.equal(normalizeOrigin("http://10.16.22.5:8080/"), "http://10.16.22.5:8080");
  assert.equal(normalizeOrigin("HTTP://LOCALHOST:8081"), "http://localhost:8081");
  assert.equal(normalizeOrigin("*"), null);
  assert.equal(normalizeOrigin("http://10.16.22.5:8080/api"), null);
  assert.equal(normalizeOrigin("ftp://10.16.22.5:8080"), null);
});

test("buildAllowedOrigins restricts dev LAN/localhost origins to non-production", () => {
  const devList = buildAllowedOrigins({
    NODE_ENV: "development",
    PORT: "8080",
    CORS_ORIGINS: "http://localhost:8081,http://localhost:8080,http://10.16.22.5:8080,*",
    CLIENT_URL: "http://localhost:5173/",
  });
  assert.ok(devList.includes("http://10.16.22.5:8080"));
  assert.ok(devList.includes("http://localhost:8080"));
  assert.ok(devList.includes("http://localhost:8081"));
  assert.ok(devList.includes("http://localhost:5173"));
  assert.ok(!devList.includes("*"));

  const prodList = buildAllowedOrigins({
    NODE_ENV: "production",
    PORT: "8080",
    CORS_ORIGINS: "https://chatty-app-sigma.vercel.app,http://10.16.22.5:8080,http://localhost:5173,http://[::1]:8080,http://insecure.example.com",
    CORS_DEV_ORIGINS: "http://10.16.22.5:8081",
    CLIENT_URL: "https://chatty-app-sigma.vercel.app",
    SERVER_URL: "https://chatty-backend-2l2t.onrender.com",
  });
  assert.ok(prodList.includes("https://chatty-app-sigma.vercel.app"));
  assert.ok(prodList.includes("https://chatty-backend-2l2t.onrender.com"));
  assert.equal(prodList.includes("http://10.16.22.5:8080"), false);
  assert.equal(prodList.includes("http://10.16.22.5:8081"), false);
  assert.equal(prodList.includes("http://localhost:5173"), false);
  assert.equal(prodList.includes("http://localhost:8080"), false);
  assert.equal(prodList.includes("http://[::1]:8080"), false);
  assert.equal(prodList.includes("http://insecure.example.com"), false);
  assert.ok(prodList.every((o) => o.startsWith("https://")));

  // Socket.IO shares the exact corsOriginValidator
  assert.equal(io.opts.cors.origin, corsOriginValidator);
  assert.equal(io.opts.cors.credentials, true);
  assert.ok(!ALLOWED_ORIGINS.includes("*"));
});

test("corsOriginValidator allows missing Origin without warning, rejects unknown origins with 403, and rate-limits bounded logs", () => {
  resetBlockedOriginLogState();
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));

  try {
    assert.equal(isAllowedOrigin(undefined), true);
    let cbErr = null;
    let cbOk = null;
    corsOriginValidator(undefined, (err, ok) => {
      cbErr = err;
      cbOk = ok;
    });
    assert.equal(cbErr, null);
    assert.equal(cbOk, true);
    assert.equal(warnings.length, 0, "Missing Origin header must not log warning");

    // Repeated blocked origin requests must be rate-limited to 1 warning in the interval
    for (let i = 0; i < 5; i++) {
      let errOut = null;
      corsOriginValidator("http://evil.example", (err) => {
        errOut = err;
      });
      assert.equal(errOut?.statusCode, 403);
      assert.equal(errOut?.isOperational, true);
      assert.equal(errOut?.errorCode, "CORS_ORIGIN_BLOCKED");
      assert.match(errOut?.message || "", /CORS blocked for origin: http:\/\/evil\.example/);
    }
    assert.equal(warnings.length, 1, "Repeated blocked origin must only warn once per interval");
    assert.match(warnings[0], /^\[CORS\] Blocked request from origin: http:\/\/evil\.example$/);

    // Flood with > 500 distinct origins still stays bounded without crashing
    for (let i = 0; i < 650; i++) {
      corsOriginValidator(`http://flood-${i}.example`, () => {});
    }
    assert.equal(warnings.length, 651);
  } finally {
    console.warn = origWarn;
    resetBlockedOriginLogState();
  }
});
