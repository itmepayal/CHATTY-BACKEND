import DeviceLinkRequest from "../models/device-link-request.model.js";
import { toObjectId } from "../../../shared/utils/object-id.util.js";

export const createOrReplacePendingRequest = async ({
  userId,
  requestId,
  deviceId,
  sessionId = null,
  deviceName = "New Device",
  platform = "unknown",
  userAgent = "",
  ip = "Unknown",
  location = "Location unavailable",
  newDevicePublicKey,
  expiresAt,
}) => {
  const uid = toObjectId(userId);
  const cleanDeviceId = String(deviceId).trim();

  // Enforce one pending request per device: expire any prior pending request for this device
  await DeviceLinkRequest.updateMany(
    {
      userId: uid,
      deviceId: cleanDeviceId,
      status: "pending",
    },
    {
      $set: { status: "expired" },
    },
  );

  const doc = new DeviceLinkRequest({
    requestId,
    userId: uid,
    deviceId: cleanDeviceId,
    sessionId: sessionId ? toObjectId(sessionId) : null,
    deviceName: String(deviceName || "New Device").trim().slice(0, 100),
    platform: platform || "unknown",
    userAgent: String(userAgent || "").slice(0, 512),
    ip: String(ip || "Unknown").slice(0, 128),
    location: String(location || "Location unavailable").slice(0, 128),
    newDevicePublicKey,
    status: "pending",
    expiresAt,
  });

  const saved = await doc.save();
  return saved.toObject();
};

export const findByRequestId = async (requestId) => {
  return DeviceLinkRequest.findOne({ requestId: String(requestId) }).lean();
};

export const findPendingForUser = async (userId, now = new Date()) => {
  return DeviceLinkRequest.find({
    userId: toObjectId(userId),
    status: "pending",
    expiresAt: { $gt: now },
  })
    .sort({ createdAt: -1 })
    .lean();
};

export const approveRequestAtomic = async (
  requestId,
  userId,
  { encryptedPayload, approverDeviceId, challengeNonce = null },
  now = new Date(),
) => {
  return DeviceLinkRequest.findOneAndUpdate(
    {
      requestId: String(requestId),
      userId: toObjectId(userId),
      status: "pending",
      expiresAt: { $gt: now },
    },
    {
      $set: {
        status: "approved",
        encryptedPayload,
        approverDeviceId: String(approverDeviceId),
        ...(challengeNonce ? { challengeNonce: String(challengeNonce) } : {}),
      },
    },
    { new: true, runValidators: true },
  ).lean();
};

export const denyRequestAtomic = async (
  requestId,
  userId,
  { approverDeviceId },
  now = new Date(),
) => {
  return DeviceLinkRequest.findOneAndUpdate(
    {
      requestId: String(requestId),
      userId: toObjectId(userId),
      status: "pending",
      expiresAt: { $gt: now },
    },
    {
      $set: {
        status: "denied",
        approverDeviceId: String(approverDeviceId),
      },
    },
    { new: true, runValidators: true },
  ).lean();
};

export const markExpiredAtomic = async (requestId) => {
  return DeviceLinkRequest.findOneAndUpdate(
    {
      requestId: String(requestId),
      status: "pending",
    },
    {
      $set: { status: "expired" },
    },
    { new: true },
  ).lean();
};

export const consumeApprovedPayloadAtomic = async (requestId, userId) => {
  // Single-use: returns pre-update doc containing encryptedPayload and clears it atomically
  return DeviceLinkRequest.findOneAndUpdate(
    {
      requestId: String(requestId),
      userId: toObjectId(userId),
      status: "approved",
      consumedAt: null,
    },
    {
      $set: {
        consumedAt: new Date(),
        encryptedPayload: null,
      },
    },
    { new: false },
  ).lean();
};

export const completeRequestAtomic = async (requestId, userId, deviceId) => {
  const now = new Date();
  return DeviceLinkRequest.findOneAndUpdate(
    {
      requestId: String(requestId),
      userId: toObjectId(userId),
      deviceId: String(deviceId),
      status: "approved",
      completedAt: null,
    },
    {
      $set: {
        completedAt: now,
        consumedAt: now,
        challengeNonce: null,
        encryptedPayload: null,
      },
    },
    { new: true },
  ).lean();
};

export const expirePendingRequestsForDevice = async (userId, deviceId) => {
  return DeviceLinkRequest.updateMany(
    {
      userId: toObjectId(userId),
      deviceId: String(deviceId),
      status: "pending",
    },
    { $set: { status: "expired" } },
  );
};

export const findExpiredPendingRequests = async (now = new Date()) => {
  return DeviceLinkRequest.find({
    status: "pending",
    expiresAt: { $lte: now },
  })
    .select("requestId userId deviceId sessionId expiresAt")
    .lean();
};

export const expireStalePendingRequests = async (now = new Date()) => {
  const expired = await findExpiredPendingRequests(now);
  if (expired.length === 0) return [];
  const ids = expired.map((e) => e.requestId);
  await DeviceLinkRequest.updateMany(
    { requestId: { $in: ids }, status: "pending" },
    { $set: { status: "expired" } },
  );
  return expired;
};

export const deleteRequestsForUser = async (userId) => {
  return DeviceLinkRequest.deleteMany({ userId: toObjectId(userId) });
};

export default {
  createOrReplacePendingRequest,
  findByRequestId,
  findPendingForUser,
  approveRequestAtomic,
  denyRequestAtomic,
  markExpiredAtomic,
  consumeApprovedPayloadAtomic,
  completeRequestAtomic,
  expirePendingRequestsForDevice,
  findExpiredPendingRequests,
  expireStalePendingRequests,
  deleteRequestsForUser,
};
