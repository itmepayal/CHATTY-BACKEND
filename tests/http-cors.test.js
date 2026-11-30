import test from "node:test";
import assert from "node:assert/strict";
import cors from "cors";
import httpCorsOptions from "../src/config/http-cors.config.js";

const preflight = (origin, path, method) => new Promise((resolve, reject) => {
  const headers = new Map();
  const req = {
    method: "OPTIONS",
    url: path,
    headers: {
      origin,
      "access-control-request-method": method,
      "access-control-request-headers": "content-type,authorization,x-chat-unlock-token,x-source-chat-id",
    },
  };
  const res = {
    statusCode: 200,
    setHeader: (name, value) => headers.set(name.toLowerCase(), value),
    getHeader: (name) => headers.get(name.toLowerCase()),
    end() { resolve({ status: this.statusCode, headers }); },
  };
  try { cors(httpCorsOptions)(req, res, reject); } catch (error) { reject(error); }
});

test("AI extraction preflight permits the source chat header with credentialed local origins", async () => {
  const paths = [["/api/v1/ai/extract-tasks", "POST"], ["/api/v1/ai/usage", "GET"], ["/api/v1/ai/memory", "GET"], ["/api/v1/ai/memory/settings", "PATCH"], ["/api/v1/ai/memory/export", "GET"], ["/api/v1/ai/memory/items", "POST"]];
  for (const origin of ["http://localhost:5173", "http://127.0.0.1:5173"]) {
    for (const [path, method] of paths) {
    const response = await preflight(origin, path, method);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.equal(response.headers.get("access-control-allow-credentials"), "true");
    for (const header of ["authorization", "x-chat-unlock-token", "x-source-chat-id"]) assert.match(response.headers.get("access-control-allow-headers"), new RegExp(header, "i"));
    assert.match(response.headers.get("access-control-allow-methods"), /OPTIONS/);
    }
  }
});
