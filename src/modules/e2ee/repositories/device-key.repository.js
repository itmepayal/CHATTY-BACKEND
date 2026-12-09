import DeviceKey from "../models/device-key.model.js";
import { toObjectId } from "../../../shared/utils/object-id.util.js";

export const upsertDeviceKey = async (
  userId,
  {
    deviceId,
    publicKey,
    deviceName,
    platform,
    keyAlgorithm,
    signedPreKey,
    oneTimePreKeys,
    supportedProtocols,
    mlsSignatureKey,
    mlsCredentialType,
    mlsCiphersuite,
    trusted,
    trustStatus,
    trustedAt,
    approvedByDeviceId,
    approvedLinkRequestId,
    verificationMethod,
    deviceAuthPublicKey,
    trustExpiresAt,
    sessionId,
    userAgent,
    incrementVersion = false,
  },
  options = {},
) => {
  const now = new Date();
  const resolvedTrustStatus =
    trustStatus ||
    (trusted === false ? "pending_verification" : "verified");
  const isVerified = resolvedTrustStatus === "verified";

  const setFields = {
    publicKey,
    deviceName: deviceName || "Web Browser",
    isRevoked: resolvedTrustStatus === "revoked",
    revokedAt: resolvedTrustStatus === "revoked" ? now : null,
    trusted: isVerified,
    trustStatus: resolvedTrustStatus,
    lastActiveAt: now,
  };
  if (isVerified) {
    setFields.trustedAt = trustedAt || now;
  }
  if (approvedByDeviceId !== undefined) setFields.approvedByDeviceId = approvedByDeviceId;
  if (approvedLinkRequestId !== undefined) setFields.approvedLinkRequestId = approvedLinkRequestId;
  if (verificationMethod !== undefined) setFields.verificationMethod = verificationMethod;
  if (deviceAuthPublicKey !== undefined) setFields.deviceAuthPublicKey = deviceAuthPublicKey;
  if (trustExpiresAt !== undefined) setFields.trustExpiresAt = trustExpiresAt;
  if (sessionId !== undefined) setFields.sessionId = sessionId || null;
  if (userAgent !== undefined) setFields.userAgent = String(userAgent || "").slice(0, 512);
  if (platform) setFields.platform = platform;
  if (keyAlgorithm) setFields.keyAlgorithm = keyAlgorithm;
  if (signedPreKey !== undefined) setFields.signedPreKey = signedPreKey;
  if (Array.isArray(oneTimePreKeys)) setFields.oneTimePreKeys = oneTimePreKeys;
  if (Array.isArray(supportedProtocols) && supportedProtocols.length > 0) {
    setFields.supportedProtocols = supportedProtocols;
  }
  if (mlsSignatureKey !== undefined) setFields.mlsSignatureKey = mlsSignatureKey;
  if (mlsCredentialType !== undefined) {
    setFields.mlsCredentialType = mlsCredentialType;
  }
  if (mlsCiphersuite !== undefined) setFields.mlsCiphersuite = mlsCiphersuite;

  const query = DeviceKey.findOneAndUpdate(
    {
      userId: toObjectId(userId),
      deviceId: String(deviceId),
    },
    {
      $set: setFields,
      ...(incrementVersion ? { $inc: { keyVersion: 1 } } : {}),
      $setOnInsert: {
        createdAt: now,
        ...(incrementVersion ? {} : { keyVersion: 1 }),
      },
    },
    {
      upsert: true,
      new: true,
      runValidators: true,
      ...options,
    },
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const upsertPendingDevice = async (
  userId,
  {
    deviceId,
    deviceName,
    platform = "unknown",
    sessionId = null,
    userAgent = "",
    deviceAuthPublicKey = null,
    trustExpiresAt = null,
  },
  options = {},
) => {
  const uid = toObjectId(userId);
  const cleanDeviceId = String(deviceId);
  const existing = await DeviceKey.findOne({ userId: uid, deviceId: cleanDeviceId }).lean();
  // Never downgrade or un-revoke an already verified or revoked device passively on login
  if (existing) {
    const patch = { lastActiveAt: new Date() };
    if (deviceName) patch.deviceName = deviceName;
    if (platform) patch.platform = platform;
    if (sessionId) patch.sessionId = sessionId;
    if (userAgent) patch.userAgent = String(userAgent).slice(0, 512);
    if (deviceAuthPublicKey) patch.deviceAuthPublicKey = deviceAuthPublicKey;
    if (trustExpiresAt) patch.trustExpiresAt = trustExpiresAt;
    return DeviceKey.findOneAndUpdate(
      { _id: existing._id },
      { $set: patch },
      { new: true, ...options },
    ).lean();
  }

  return DeviceKey.findOneAndUpdate(
    { userId: uid, deviceId: cleanDeviceId },
    {
      $setOnInsert: {
        userId: uid,
        deviceId: cleanDeviceId,
        publicKey: null,
        deviceName: deviceName || "New Device",
        platform: platform || "unknown",
        trusted: false,
        trustStatus: "pending_verification",
        isRevoked: false,
        verificationMethod: "pending",
        sessionId: sessionId || null,
        userAgent: String(userAgent || "").slice(0, 512),
        deviceAuthPublicKey: deviceAuthPublicKey || null,
        trustExpiresAt: trustExpiresAt || null,
        lastActiveAt: new Date(),
      },
    },
    { upsert: true, new: true, runValidators: true, ...options },
  ).lean();
};

export const countDeviceHistoryForUser = async (userId) => {
  return DeviceKey.countDocuments({ userId: toObjectId(userId) });
};

export const countRevokedDevicesForUser = async (userId) => {
  return DeviceKey.countDocuments({
    userId: toObjectId(userId),
    $or: [{ isRevoked: true }, { trustStatus: "revoked" }],
  });
};

export const findDeviceByUserAndId = async (userId, deviceId, options = {}) => {
  const query = DeviceKey.findOne({
    userId: toObjectId(userId),
    deviceId: String(deviceId),
  });

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const findActiveDevicesForUser = async (userId, options = {}) => {
  const query = DeviceKey.find({
    userId: toObjectId(userId),
    isRevoked: false,
    trusted: { $ne: false },
    trustStatus: { $in: ["verified", null] },
  }).select(
    "userId deviceId publicKey signedPreKey oneTimePreKeys deviceName platform keyAlgorithm supportedProtocols mlsSignatureKey mlsCredentialType mlsCiphersuite keyVersion trusted trustStatus sessionId userAgent lastActiveAt createdAt",
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const findTrustedDevicesForUser = async (userId, options = {}) => {
  const query = DeviceKey.find({
    userId: toObjectId(userId),
    isRevoked: false,
    trusted: { $ne: false },
    trustStatus: { $in: ["verified", null] },
  }).select(
    "userId deviceId publicKey deviceName platform keyVersion trusted trustStatus sessionId userAgent lastActiveAt createdAt",
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const countTrustedDevicesForUser = async (userId) => {
  return DeviceKey.countDocuments({
    userId: toObjectId(userId),
    isRevoked: false,
    trusted: { $ne: false },
    trustStatus: { $in: ["verified", null] },
  });
};

export const findAllDevicesForUser = async (userId, options = {}) => {
  const query = DeviceKey.find({
    userId: toObjectId(userId),
  }).select(
    "userId deviceId publicKey signedPreKey oneTimePreKeys deviceName platform keyAlgorithm supportedProtocols mlsSignatureKey mlsCredentialType mlsCiphersuite keyVersion trusted trustStatus trustedAt approvedByDeviceId verificationMethod sessionId userAgent isRevoked revokedAt lastActiveAt createdAt",
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const findActiveDevicesForUsers = async (userIds, options = {}) => {
  const objectIds = (userIds || []).map(toObjectId);
  const query = DeviceKey.find({
    userId: { $in: objectIds },
    isRevoked: false,
    trusted: { $ne: false },
    trustStatus: { $in: ["verified", null] },
  }).select(
    "userId deviceId publicKey signedPreKey oneTimePreKeys deviceName platform keyAlgorithm supportedProtocols mlsSignatureKey mlsCredentialType mlsCiphersuite keyVersion lastActiveAt createdAt",
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const revokeDevice = async (userId, deviceId, options = {}) => {
  const now = new Date();
  const query = DeviceKey.findOneAndUpdate(
    {
      userId: toObjectId(userId),
      deviceId: String(deviceId),
    },
    {
      $set: {
        isRevoked: true,
        trusted: false,
        trustStatus: "revoked",
        revokedAt: now,
        lastActiveAt: now,
      },
    },
    {
      new: true,
      ...options,
    },
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const renameDeviceByUserAndId = async (
  userId,
  deviceId,
  deviceName,
  options = {},
) => {
  const query = DeviceKey.findOneAndUpdate(
    {
      userId: toObjectId(userId),
      deviceId: String(deviceId),
      isRevoked: false,
    },
    {
      $set: {
        deviceName: String(deviceName).trim(),
        lastActiveAt: new Date(),
      },
    },
    {
      new: true,
      runValidators: true,
      ...options,
    },
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const updateDeviceActivity = async (userId, deviceId, options = {}) => {
  const query = DeviceKey.updateOne(
    {
      userId: toObjectId(userId),
      deviceId: String(deviceId),
      isRevoked: false,
    },
    {
      $set: {
        lastActiveAt: new Date(),
      },
    },
    options,
  );

  if (options.session) query.session(options.session);

  return query;
};

export const deleteDevicesForUser = async (userId, options = {}) => {
  const query = DeviceKey.deleteMany(
    {
      userId: toObjectId(userId),
    },
    options,
  );

  if (options.session) query.session(options.session);

  return query;
};

const deviceKeyRepository = Object.freeze({
  upsertDeviceKey,
  upsertPendingDevice,
  countDeviceHistoryForUser,
  countRevokedDevicesForUser,
  findDeviceByUserAndId,
  findActiveDevicesForUser,
  findTrustedDevicesForUser,
  countTrustedDevicesForUser,
  findAllDevicesForUser,
  findActiveDevicesForUsers,
  revokeDevice,
  renameDeviceByUserAndId,
  updateDeviceActivity,
  deleteDevicesForUser,
});

export default deviceKeyRepository;
