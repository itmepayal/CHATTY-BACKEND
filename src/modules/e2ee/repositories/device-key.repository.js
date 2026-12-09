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
    sessionId,
    userAgent,
    incrementVersion = false,
  },
  options = {},
) => {
  const setFields = {
    publicKey,
    deviceName: deviceName || "Web Browser",
    isRevoked: false,
    revokedAt: null,
    lastActiveAt: new Date(),
  };
  if (trusted !== undefined) {
    setFields.trusted = Boolean(trusted);
  } else {
    setFields.trusted = true;
  }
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
        createdAt: new Date(),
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
  }).select(
    "userId deviceId publicKey signedPreKey oneTimePreKeys deviceName platform keyAlgorithm supportedProtocols mlsSignatureKey mlsCredentialType mlsCiphersuite keyVersion trusted sessionId userAgent lastActiveAt createdAt",
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const findTrustedDevicesForUser = async (userId, options = {}) => {
  const query = DeviceKey.find({
    userId: toObjectId(userId),
    isRevoked: false,
    trusted: { $ne: false },
  }).select(
    "userId deviceId publicKey deviceName platform keyVersion trusted sessionId userAgent lastActiveAt createdAt",
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const countTrustedDevicesForUser = async (userId) => {
  return DeviceKey.countDocuments({
    userId: toObjectId(userId),
    isRevoked: false,
    trusted: { $ne: false },
  });
};

export const findAllDevicesForUser = async (userId, options = {}) => {
  const query = DeviceKey.find({
    userId: toObjectId(userId),
  }).select(
    "userId deviceId publicKey signedPreKey oneTimePreKeys deviceName platform keyAlgorithm supportedProtocols mlsSignatureKey mlsCredentialType mlsCiphersuite keyVersion trusted sessionId userAgent isRevoked revokedAt lastActiveAt createdAt",
  );

  if (options.session) query.session(options.session);

  return options.lean === false ? query : query.lean();
};

export const findActiveDevicesForUsers = async (userIds, options = {}) => {
  const objectIds = (userIds || []).map(toObjectId);
  const query = DeviceKey.find({
    userId: { $in: objectIds },
    isRevoked: false,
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
  findDeviceByUserAndId,
  findActiveDevicesForUser,
  findTrustedDevicesForUser,
  countTrustedDevicesForUser,
  findActiveDevicesForUsers,
  revokeDevice,
  renameDeviceByUserAndId,
  updateDeviceActivity,
  deleteDevicesForUser,
});

export default deviceKeyRepository;
