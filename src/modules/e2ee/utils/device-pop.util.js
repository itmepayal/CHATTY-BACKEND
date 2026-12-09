import crypto from "crypto";

const CHALLENGE_TTL_MS = 120_000;
const MAX_ACTIVE_CHALLENGES = 5000;
const POP_HKDF_INFO = Buffer.from("chatty-device-pop-v1", "utf8");

const activeChallenges = new Map();

function pruneExpiredChallenges(now = Date.now()) {
  if (activeChallenges.size <= MAX_ACTIVE_CHALLENGES) {
    for (const [id, entry] of activeChallenges.entries()) {
      if (entry.expiresAt <= now) {
        activeChallenges.delete(id);
      }
    }
    return;
  }
  const entries = Array.from(activeChallenges.entries()).sort(
    (a, b) => a[1].expiresAt - b[1].expiresAt,
  );
  const removeCount = Math.max(0, entries.length - MAX_ACTIVE_CHALLENGES + 100);
  for (let i = 0; i < removeCount; i += 1) {
    activeChallenges.delete(entries[i][0]);
  }
}

function pad32(buf) {
  if (buf.length === 32) return buf;
  if (buf.length > 32) return buf.subarray(buf.length - 32);
  const out = Buffer.alloc(32);
  buf.copy(out, 32 - buf.length);
  return out;
}

export function jwkToUncompressedPoint(jwk) {
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new Error("Invalid P-256 public JWK.");
  }
  const x = pad32(Buffer.from(String(jwk.x), "base64url"));
  const y = pad32(Buffer.from(String(jwk.y), "base64url"));
  return Buffer.concat([Buffer.from([0x04]), x, y]);
}

export function uncompressedPointToJwk(point) {
  if (!Buffer.isBuffer(point) || point.length !== 65 || point[0] !== 0x04) {
    throw new Error("Invalid uncompressed P-256 public key point.");
  }
  return {
    kty: "EC",
    crv: "P-256",
    x: point.subarray(1, 33).toString("base64url"),
    y: point.subarray(33, 65).toString("base64url"),
  };
}

export function buildPopCanonicalMessage({
  purpose = "device_verify",
  userId,
  deviceId,
  challengeId,
  requestId = "",
}) {
  return `chatty:device-pop:v1|${purpose}|${String(userId)}|${String(deviceId)}|${String(challengeId)}|${String(requestId || "")}`;
}

export function issueDevicePopChallenge({
  userId,
  deviceId,
  sessionId = null,
  purpose = "device_verify",
  requestId = null,
  expectedPublicKey,
}) {
  pruneExpiredChallenges();
  if (!expectedPublicKey) {
    throw new Error("Expected public key is required to issue PoP challenge.");
  }
  // Validate format up front
  jwkToUncompressedPoint(expectedPublicKey);

  const ecdh = crypto.createECDH("prime256v1");
  const serverPublicPoint = ecdh.generateKeys();
  const serverPrivateKeyHex = ecdh.getPrivateKey("hex");
  const serverEphemeralPublicKey = uncompressedPointToJwk(serverPublicPoint);

  const challengeId = crypto.randomUUID();
  const nonce = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;

  activeChallenges.set(challengeId, {
    challengeId,
    nonce,
    userId: String(userId),
    deviceId: String(deviceId),
    sessionId: sessionId ? String(sessionId) : "",
    purpose: String(purpose || "device_verify"),
    requestId: requestId ? String(requestId) : "",
    expectedPublicKey,
    serverPrivateKeyHex,
    expiresAt,
  });

  return {
    challengeId,
    nonce,
    serverEphemeralPublicKey,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export function verifyAndConsumeDevicePopChallenge({
  challengeId,
  proofMac,
  userId,
  deviceId,
  sessionId = null,
  purpose = "device_verify",
  requestId = null,
}) {
  if (!challengeId || !proofMac || typeof proofMac !== "string") {
    return { valid: false, reason: "MISSING_PROOF" };
  }
  const entry = activeChallenges.get(String(challengeId));
  if (!entry) {
    return { valid: false, reason: "CHALLENGE_NOT_FOUND" };
  }
  // Atomic single-use deletion before checking
  activeChallenges.delete(String(challengeId));

  if (Date.now() > entry.expiresAt) {
    return { valid: false, reason: "CHALLENGE_EXPIRED" };
  }
  if (
    entry.userId !== String(userId) ||
    entry.deviceId !== String(deviceId) ||
    entry.purpose !== String(purpose || "device_verify")
  ) {
    return { valid: false, reason: "CHALLENGE_CONTEXT_MISMATCH" };
  }
  if (entry.sessionId && (!sessionId || entry.sessionId !== String(sessionId))) {
    return { valid: false, reason: "CHALLENGE_SESSION_MISMATCH" };
  }
  if (entry.requestId && String(requestId || "") !== entry.requestId) {
    return { valid: false, reason: "CHALLENGE_REQUEST_MISMATCH" };
  }

  try {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(entry.serverPrivateKeyHex, "hex"));
    const peerPoint = jwkToUncompressedPoint(entry.expectedPublicKey);
    const sharedSecret = ecdh.computeSecret(peerPoint);

    const hkdfKey = Buffer.from(
      crypto.hkdfSync(
        "sha256",
        sharedSecret,
        Buffer.from(entry.nonce, "base64url"),
        POP_HKDF_INFO,
        32,
      ),
    );
    const msg = buildPopCanonicalMessage({
      purpose: entry.purpose,
      userId: entry.userId,
      deviceId: entry.deviceId,
      challengeId: entry.challengeId,
      requestId: entry.requestId,
    });
    const expectedMac = crypto
      .createHmac("sha256", hkdfKey)
      .update(msg, "utf8")
      .digest("base64url");

    const actualBuf = Buffer.from(proofMac.trim(), "utf8");
    const expectedBuf = Buffer.from(expectedMac, "utf8");
    if (
      actualBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(actualBuf, expectedBuf)
    ) {
      return { valid: false, reason: "INVALID_PROOF_MAC" };
    }

    return {
      valid: true,
      challengeId: entry.challengeId,
      verifiedPublicKey: entry.expectedPublicKey,
    };
  } catch (err) {
    return { valid: false, reason: err?.message || "POP_VERIFY_ERROR" };
  }
}

export function clearPopChallengesForTest() {
  activeChallenges.clear();
}

export default {
  jwkToUncompressedPoint,
  uncompressedPointToJwk,
  buildPopCanonicalMessage,
  issueDevicePopChallenge,
  verifyAndConsumeDevicePopChallenge,
  clearPopChallengesForTest,
};
