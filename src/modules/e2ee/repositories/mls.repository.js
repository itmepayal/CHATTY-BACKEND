import MlsKeyPackage from "../models/mls-key-package.model.js";
import MlsConversation from "../models/mls-conversation.model.js";
import MlsHandshake from "../models/mls-handshake.model.js";
import { toObjectId } from "../../../shared/utils/object-id.util.js";

export const upsertKeyPackages = async (userId, deviceId, packages = []) => {
  if (!packages.length) return { upsertedCount: 0, matchedCount: 0 };
  const uid = toObjectId(userId);
  const cleanDeviceId = String(deviceId);

  const ops = packages.map((pkg) => ({
    updateOne: {
      filter: {
        userId: uid,
        deviceId: cleanDeviceId,
        keyPackageRef: String(pkg.keyPackageRef),
      },
      update: {
        $setOnInsert: {
          userId: uid,
          deviceId: cleanDeviceId,
          keyPackageRef: String(pkg.keyPackageRef),
          keyPackage: pkg.keyPackage,
          ciphersuite: Number(pkg.ciphersuite),
          protocolVersion: "mls-v3",
          isLastResort: Boolean(pkg.isLastResort),
          status: "available",
          expiresAt: pkg.expiresAt ? new Date(pkg.expiresAt) : null,
        },
      },
      upsert: true,
    },
  }));

  return MlsKeyPackage.bulkWrite(ops, { ordered: false });
};

export const countAvailableKeyPackages = async (userId, deviceId) => {
  const now = new Date();
  return MlsKeyPackage.countDocuments({
    userId: toObjectId(userId),
    deviceId: String(deviceId),
    status: "available",
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
  });
};

/**
 * Atomically consumes one available ephemeral KeyPackage for a device;
 * falls back to reading an available last-resort package only if no ephemeral package remains.
 */
export const claimKeyPackageForDevice = async ({
  targetUserId,
  targetDeviceId,
  claimerUserId,
  ciphersuite = null,
}) => {
  const now = new Date();
  const baseFilter = {
    userId: toObjectId(targetUserId),
    deviceId: String(targetDeviceId),
    status: "available",
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    ...(ciphersuite != null ? { ciphersuite: Number(ciphersuite) } : {}),
  };

  // 1. Prefer one-time ephemeral KeyPackage with atomic consume
  const ephemeral = await MlsKeyPackage.findOneAndUpdate(
    { ...baseFilter, isLastResort: false },
    {
      $set: {
        status: "consumed",
        consumedAt: now,
        consumedByUserId: toObjectId(claimerUserId),
      },
    },
    {
      sort: { createdAt: 1 },
      new: true,
    },
  ).lean();

  if (ephemeral) {
    return ephemeral;
  }

  // 2. Fall back to last-resort KeyPackage (remains reusable per RFC 9420 §16.8)
  return MlsKeyPackage.findOne({ ...baseFilter, isLastResort: true })
    .sort({ createdAt: -1 })
    .lean();
};

export const revokeKeyPackagesForDevice = async (userId, deviceId) => {
  return MlsKeyPackage.updateMany(
    {
      userId: toObjectId(userId),
      deviceId: String(deviceId),
      status: "available",
    },
    {
      $set: {
        status: "revoked",
      },
    },
  );
};

export const findConversationByTarget = async (conversationType, conversationId) => {
  return MlsConversation.findOne({
    conversationType,
    conversationId: String(conversationId),
  }).lean();
};

export const findConversationByMlsGroupId = async (mlsGroupId) => {
  return MlsConversation.findOne({
    mlsGroupId: String(mlsGroupId),
  }).lean();
};

export const createConversationState = async (doc) => {
  return MlsConversation.create({
    ...doc,
    participantUserIds: (doc.participantUserIds || []).map(toObjectId),
    createdByUserId: toObjectId(doc.createdByUserId),
  });
};

export const syncConversationParticipants = async (mlsGroupId, participantUserIds) => {
  return MlsConversation.findOneAndUpdate(
    { mlsGroupId: String(mlsGroupId) },
    {
      $set: {
        participantUserIds: participantUserIds.map(toObjectId),
      },
    },
    { new: true },
  ).lean();
};

/**
 * Atomic compare-and-swap on MLS epoch to serialize concurrent commits and prevent replay/forks.
 */
export const advanceEpochAtomically = async (mlsGroupId, expectedEpoch) => {
  return MlsConversation.findOneAndUpdate(
    {
      mlsGroupId: String(mlsGroupId),
      epoch: Number(expectedEpoch),
    },
    {
      $inc: {
        epoch: 1,
        lastCommitSequence: 1,
      },
    },
    { new: true },
  ).lean();
};

export const rollbackEpochIfUnchanged = async (mlsGroupId, expectedNewEpoch) => {
  return MlsConversation.findOneAndUpdate(
    {
      mlsGroupId: String(mlsGroupId),
      epoch: Number(expectedNewEpoch),
    },
    {
      $inc: {
        epoch: -1,
      },
    },
    { new: true },
  ).lean();
};

export const incrementCommitSequence = async (mlsGroupId) => {
  return MlsConversation.findOneAndUpdate(
    { mlsGroupId: String(mlsGroupId) },
    { $inc: { lastCommitSequence: 1 } },
    { new: true },
  ).lean();
};

export const createHandshakeRecord = async (doc) => {
  return MlsHandshake.create({
    ...doc,
    senderUserId: toObjectId(doc.senderUserId),
    targetUserId: doc.targetUserId ? toObjectId(doc.targetUserId) : null,
  });
};

export const findHandshakeByClientId = async (senderUserId, clientId) => {
  if (!clientId) return null;
  return MlsHandshake.findOne({
    senderUserId: toObjectId(senderUserId),
    clientId: String(clientId),
  }).lean();
};

export const listHandshakeEventsAfter = async (
  mlsGroupId,
  { afterEpoch = 0, afterSequence = 0, limit = 100 } = {},
) => {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  return MlsHandshake.find({
    mlsGroupId: String(mlsGroupId),
    messageType: { $in: ["proposal", "commit"] },
    $or: [
      { epoch: { $gt: Number(afterEpoch) } },
      { epoch: Number(afterEpoch), sequence: { $gt: Number(afterSequence) } },
    ],
  })
    .sort({ epoch: 1, sequence: 1, createdAt: 1 })
    .limit(safeLimit)
    .lean();
};

export const listPendingWelcomesForDevice = async (userId, deviceId) => {
  return MlsHandshake.find({
    targetUserId: toObjectId(userId),
    targetDeviceId: String(deviceId),
    messageType: "welcome",
    ackedAt: null,
  })
    .sort({ createdAt: 1 })
    .limit(100)
    .lean();
};

export const ackWelcomeForDevice = async (welcomeId, userId, deviceId) => {
  return MlsHandshake.findOneAndUpdate(
    {
      _id: toObjectId(welcomeId),
      targetUserId: toObjectId(userId),
      targetDeviceId: String(deviceId),
      messageType: "welcome",
    },
    { $set: { ackedAt: new Date() } },
    { new: true },
  ).lean();
};

const mlsRepository = Object.freeze({
  upsertKeyPackages,
  countAvailableKeyPackages,
  claimKeyPackageForDevice,
  revokeKeyPackagesForDevice,
  findConversationByTarget,
  findConversationByMlsGroupId,
  createConversationState,
  syncConversationParticipants,
  advanceEpochAtomically,
  rollbackEpochIfUnchanged,
  incrementCommitSequence,
  createHandshakeRecord,
  findHandshakeByClientId,
  listHandshakeEventsAfter,
  listPendingWelcomesForDevice,
  ackWelcomeForDevice,
});

export default mlsRepository;
