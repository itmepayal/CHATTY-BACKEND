import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import * as deviceKeyRepository from "../repositories/device-key.repository.js";
import * as mlsRepository from "../repositories/mls.repository.js";
import Contact from "../../contacts/models/contact.model.js";
import Group from "../../groups/models/group.model.js";
import { assertCanMessage } from "../../messaging/utils/chat-guard.js";
import { getGroupAndMember } from "../../groups/helpers/group.member.helpers.js";
import { io } from "../../../infrastructure/socket/socket.js";

export const MLS_PROTOCOL_VERSION = "mls-v3";

export const buildCanonicalDmConversationId = (userA, userB) => {
  const [first, second] = [String(userA), String(userB)].sort();
  return `${first}:${second}`;
};

const assertNoForbiddenSecrets = (value, fieldName = "payload") => {
  if (typeof value !== "string") return;
  const lowered = value.toLowerCase();
  if (
    lowered.includes("privatekey") ||
    lowered.includes("epochsecret") ||
    lowered.includes("signatureprivate")
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Private key or epoch secret material is forbidden in ${fieldName}.`,
    );
  }
};

export const assertActiveOwnedDevice = async (userId, deviceId) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid deviceId is required.");
  }
  const device = await deviceKeyRepository.findDeviceByUserAndId(userId, deviceId);
  if (!device) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Device must be registered before performing MLS operations.",
    );
  }
  if (device.isRevoked) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Revoked device is not authorized for MLS operations.",
    );
  }
  return device;
};

const assertTargetUserAuthorized = async (callerId, targetUserId) => {
  if (String(callerId) === String(targetUserId)) {
    return true;
  }

  const isMutual = await Contact.isMutualContact(callerId, targetUserId);
  if (isMutual) return true;

  const sharesGroup = await Group.exists({
    "members.userId": { $all: [callerId, targetUserId] },
    isDeleted: { $ne: true },
  });
  if (sharesGroup) return true;

  throw new ApiError(
    StatusCodes.FORBIDDEN,
    "Not authorized to claim MLS KeyPackages for this user.",
  );
};

export const assertConversationAuthorized = async (
  userId,
  conversationType,
  conversationId,
) => {
  const meStr = String(userId);

  if (conversationType === "dm") {
    const parts = String(conversationId || "").split(":");
    if (
      parts.length !== 2 ||
      !isValidObjectId(parts[0]) ||
      !isValidObjectId(parts[1]) ||
      parts[0] === parts[1]
    ) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "DM conversationId must have canonical '<userA>:<userB>' format.",
      );
    }
    const expectedCanonical = buildCanonicalDmConversationId(parts[0], parts[1]);
    if (conversationId !== expectedCanonical) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "DM conversationId must be canonically sorted.",
      );
    }
    if (parts[0] !== meStr && parts[1] !== meStr) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "You are not a participant of this DM conversation.",
      );
    }
    const peerId = parts[0] === meStr ? parts[1] : parts[0];
    await assertCanMessage(userId, peerId);
    return {
      canonicalId: expectedCanonical,
      participantUserIds: [parts[0], parts[1]],
      peerId,
    };
  }

  if (conversationType === "group") {
    if (!isValidObjectId(conversationId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group conversationId.");
    }
    const { group } = await getGroupAndMember(conversationId, userId);
    const participantUserIds = (group.members || []).map((m) => String(m.userId));
    return {
      canonicalId: String(group._id),
      participantUserIds,
      group,
    };
  }

  throw new ApiError(StatusCodes.BAD_REQUEST, "Unsupported conversationType.");
};

export const getMlsCapabilitiesStatus = async (userId) => {
  const devices = await deviceKeyRepository.findActiveDevicesForUser(userId);
  return {
    mlsReadyForRelay: true,
    supportedProtocolVersions: ["legacy-v1", "legacy-v2", MLS_PROTOCOL_VERSION],
    activeDevicesCount: devices.length,
    mlsEnabledDevicesCount: devices.filter((d) =>
      (d.supportedProtocols || []).includes(MLS_PROTOCOL_VERSION),
    ).length,
    devices: devices.map((d) => ({
      deviceId: d.deviceId,
      platform: d.platform || "unknown",
      supportedProtocols: d.supportedProtocols || ["legacy-v2"],
      hasMlsCredential: Boolean(d.mlsSignatureKey),
      mlsCiphersuite: d.mlsCiphersuite || null,
    })),
  };
};

export const uploadKeyPackages = async (userId, { deviceId, packages }) => {
  await assertActiveOwnedDevice(userId, deviceId);
  for (const pkg of packages) {
    assertNoForbiddenSecrets(pkg.keyPackage, "keyPackage");
  }

  await mlsRepository.upsertKeyPackages(userId, deviceId, packages);
  const availableCount = await mlsRepository.countAvailableKeyPackages(userId, deviceId);

  return {
    deviceId,
    uploaded: packages.length,
    availableCount,
  };
};

export const getKeyPackageCount = async (userId, deviceId) => {
  await assertActiveOwnedDevice(userId, deviceId);
  const availableCount = await mlsRepository.countAvailableKeyPackages(userId, deviceId);
  return {
    deviceId,
    availableCount,
  };
};

export const claimKeyPackages = async (
  callerId,
  { targetUserIds, ciphersuite, excludeDeviceIds = [] },
) => {
  const uniqueTargetIds = [...new Set(targetUserIds.map(String))];
  const excludeSet = new Set((excludeDeviceIds || []).map(String));

  for (const uid of uniqueTargetIds) {
    await assertTargetUserAuthorized(callerId, uid);
  }

  const activeDevices = await deviceKeyRepository.findActiveDevicesForUsers(
    uniqueTargetIds,
  );

  const claimed = [];
  const missingDevices = [];

  for (const dev of activeDevices) {
    if (excludeSet.has(String(dev.deviceId))) continue;
    const pkg = await mlsRepository.claimKeyPackageForDevice({
      targetUserId: dev.userId,
      targetDeviceId: dev.deviceId,
      claimerUserId: callerId,
      ciphersuite: ciphersuite ?? null,
    });
    if (pkg) {
      claimed.push({
        userId: String(dev.userId),
        deviceId: dev.deviceId,
        platform: dev.platform || "unknown",
        keyPackageRef: pkg.keyPackageRef,
        keyPackage: pkg.keyPackage,
        ciphersuite: pkg.ciphersuite,
        isLastResort: Boolean(pkg.isLastResort),
      });
    } else {
      missingDevices.push({
        userId: String(dev.userId),
        deviceId: dev.deviceId,
      });
    }
  }

  return {
    claimed,
    missingDevices,
    claimedCount: claimed.length,
  };
};

export const initMlsConversation = async (
  callerId,
  { conversationType, conversationId, mlsGroupId, senderDeviceId, ciphersuite },
) => {
  await assertActiveOwnedDevice(callerId, senderDeviceId);
  const { canonicalId, participantUserIds } = await assertConversationAuthorized(
    callerId,
    conversationType,
    conversationId,
  );

  const existing = await mlsRepository.findConversationByTarget(
    conversationType,
    canonicalId,
  );
  if (existing) {
    if (existing.mlsGroupId !== String(mlsGroupId)) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        "An MLS conversation is already initialized with a different mlsGroupId.",
      );
    }
    return {
      created: false,
      conversation: {
        conversationType: existing.conversationType,
        conversationId: existing.conversationId,
        mlsGroupId: existing.mlsGroupId,
        ciphersuite: existing.ciphersuite,
        epoch: existing.epoch,
        protocolVersion: existing.protocolVersion,
      },
    };
  }

  try {
    const created = await mlsRepository.createConversationState({
      conversationType,
      conversationId: canonicalId,
      mlsGroupId: String(mlsGroupId),
      participantUserIds,
      ciphersuite: Number(ciphersuite),
      epoch: 0,
      lastCommitSequence: 0,
      createdByUserId: callerId,
      createdByDeviceId: senderDeviceId,
    });

    return {
      created: true,
      conversation: {
        conversationType: created.conversationType,
        conversationId: created.conversationId,
        mlsGroupId: created.mlsGroupId,
        ciphersuite: created.ciphersuite,
        epoch: created.epoch,
        protocolVersion: created.protocolVersion,
      },
    };
  } catch (err) {
    if (err?.code === 11000) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        "Concurrent MLS conversation initialization detected.",
      );
    }
    throw err;
  }
};

export const getMlsConversationState = async (
  callerId,
  conversationType,
  conversationId,
) => {
  const { canonicalId, participantUserIds } = await assertConversationAuthorized(
    callerId,
    conversationType,
    conversationId,
  );

  const conv = await mlsRepository.findConversationByTarget(
    conversationType,
    canonicalId,
  );
  const activeDevices = await deviceKeyRepository.findActiveDevicesForUsers(
    participantUserIds,
  );

  return {
    initialized: Boolean(conv),
    conversation: conv
      ? {
          conversationType: conv.conversationType,
          conversationId: conv.conversationId,
          mlsGroupId: conv.mlsGroupId,
          ciphersuite: conv.ciphersuite,
          epoch: conv.epoch,
          lastCommitSequence: conv.lastCommitSequence,
          protocolVersion: conv.protocolVersion,
        }
      : null,
    activeParticipantDevices: activeDevices.map((d) => ({
      userId: String(d.userId),
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      platform: d.platform || "unknown",
      supportedProtocols: d.supportedProtocols || ["legacy-v2"],
      mlsSignatureKey: d.mlsSignatureKey || null,
      mlsCredentialType: d.mlsCredentialType || null,
      mlsCiphersuite: d.mlsCiphersuite || null,
    })),
  };
};

export const relayMlsMessage = async (
  callerId,
  {
    conversationType,
    conversationId,
    mlsGroupId,
    messageType,
    epoch,
    senderDeviceId,
    payload,
    clientId = null,
    welcomes = [],
    consumedKeyPackageRefs = [],
  },
) => {
  await assertActiveOwnedDevice(callerId, senderDeviceId);
  assertNoForbiddenSecrets(payload, "MLS relay payload");

  const { canonicalId, participantUserIds } = await assertConversationAuthorized(
    callerId,
    conversationType,
    conversationId,
  );

  if (clientId) {
    const duplicate = await mlsRepository.findHandshakeByClientId(callerId, clientId);
    if (duplicate) {
      return {
        isDuplicate: true,
        event: {
          id: String(duplicate._id),
          mlsGroupId: duplicate.mlsGroupId,
          messageType: duplicate.messageType,
          protocolVersion: duplicate.protocolVersion,
          epoch: duplicate.epoch,
          sequence: duplicate.sequence,
          senderUserId: String(duplicate.senderUserId),
          senderDeviceId: duplicate.senderDeviceId,
        },
      };
    }
  }

  const conv = await mlsRepository.findConversationByTarget(
    conversationType,
    canonicalId,
  );
  if (!conv || conv.mlsGroupId !== String(mlsGroupId)) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "MLS conversation state not initialized for this conversation.",
    );
  }

  // Validate Welcome targets against authorized participants & non-revoked devices
  const participantSet = new Set(participantUserIds.map(String));
  if (Array.isArray(welcomes) && welcomes.length > 0) {
    if (messageType !== "commit") {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "MLS Welcomes may only accompany a Commit.",
      );
    }
    const targetDevices = await deviceKeyRepository.findActiveDevicesForUsers(
      welcomes.map((w) => w.targetUserId),
    );
    const activeDeviceMap = new Set(
      targetDevices.map((d) => `${String(d.userId)}:${String(d.deviceId)}`),
    );

    for (const w of welcomes) {
      if (!participantSet.has(String(w.targetUserId))) {
        throw new ApiError(
          StatusCodes.FORBIDDEN,
          "Welcome target user is not an authorized conversation participant.",
        );
      }
      if (!activeDeviceMap.has(`${String(w.targetUserId)}:${String(w.targetDeviceId)}`)) {
        throw new ApiError(
          StatusCodes.FORBIDDEN,
          "Welcome target device is missing or revoked.",
        );
      }
      assertNoForbiddenSecrets(w.payload, "MLS welcome payload");
    }
  }

  let saved;
  let newEpoch = conv.epoch;

  if (messageType === "commit") {
    const advanced = await mlsRepository.advanceEpochAtomically(
      conv.mlsGroupId,
      epoch,
    );
    if (!advanced) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        `Epoch mismatch for MLS Commit. Expected current epoch ${conv.epoch}, received ${epoch}. Sync before committing.`,
      );
    }
    newEpoch = advanced.epoch;

    try {
      await mlsRepository.syncConversationParticipants(
        conv.mlsGroupId,
        participantUserIds,
      );
      saved = await mlsRepository.createHandshakeRecord({
        conversationType,
        conversationId: canonicalId,
        mlsGroupId: conv.mlsGroupId,
        messageType: "commit",
        protocolVersion: MLS_PROTOCOL_VERSION,
        epoch: newEpoch,
        sequence: advanced.lastCommitSequence,
        senderUserId: callerId,
        senderDeviceId,
        payload,
        clientId,
        consumedKeyPackageRefs,
      });
    } catch (err) {
      await mlsRepository.rollbackEpochIfUnchanged(conv.mlsGroupId, newEpoch).catch(() => {});
      throw err;
    }

    for (const w of welcomes) {
      const welcomeDoc = await mlsRepository.createHandshakeRecord({
        conversationType,
        conversationId: canonicalId,
        mlsGroupId: conv.mlsGroupId,
        messageType: "welcome",
        protocolVersion: MLS_PROTOCOL_VERSION,
        epoch: newEpoch,
        sequence: advanced.lastCommitSequence,
        senderUserId: callerId,
        senderDeviceId,
        targetUserId: w.targetUserId,
        targetDeviceId: w.targetDeviceId,
        payload: w.payload,
        consumedKeyPackageRefs: w.keyPackageRef ? [w.keyPackageRef] : [],
      });

      io.to(String(w.targetUserId)).emit("e2ee:mls:welcome", {
        welcomeId: String(welcomeDoc._id),
        conversationType,
        conversationId: canonicalId,
        mlsGroupId: conv.mlsGroupId,
        epoch: newEpoch,
        targetUserId: String(w.targetUserId),
        targetDeviceId: String(w.targetDeviceId),
        senderUserId: String(callerId),
        senderDeviceId,
        payload: w.payload,
        protocolVersion: MLS_PROTOCOL_VERSION,
      });
    }
  } else if (messageType === "proposal") {
    if (Number(epoch) !== Number(conv.epoch)) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        `Proposal epoch mismatch. Current epoch is ${conv.epoch}.`,
      );
    }
    const seqUpdated = await mlsRepository.incrementCommitSequence(conv.mlsGroupId);
    saved = await mlsRepository.createHandshakeRecord({
      conversationType,
      conversationId: canonicalId,
      mlsGroupId: conv.mlsGroupId,
      messageType: "proposal",
      protocolVersion: MLS_PROTOCOL_VERSION,
      epoch: conv.epoch,
      sequence: seqUpdated?.lastCommitSequence || 1,
      senderUserId: callerId,
      senderDeviceId,
      payload,
      clientId,
    });
  } else {
    // Application message: must reference active epoch (or immediate prior in-flight epoch)
    if (
      Number(epoch) > Number(conv.epoch) ||
      Number(epoch) < Math.max(0, Number(conv.epoch) - 1)
    ) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        `Invalid MLS application epoch ${epoch}; current conversation epoch is ${conv.epoch}.`,
      );
    }
    const seqUpdated = await mlsRepository.incrementCommitSequence(conv.mlsGroupId);
    saved = await mlsRepository.createHandshakeRecord({
      conversationType,
      conversationId: canonicalId,
      mlsGroupId: conv.mlsGroupId,
      messageType: "application",
      protocolVersion: MLS_PROTOCOL_VERSION,
      epoch: Number(epoch),
      sequence: seqUpdated?.lastCommitSequence || 1,
      senderUserId: callerId,
      senderDeviceId,
      payload,
      clientId,
    });
  }

  const broadcastEvent = {
    id: String(saved._id),
    conversationType,
    conversationId: canonicalId,
    mlsGroupId: conv.mlsGroupId,
    messageType: saved.messageType,
    protocolVersion: MLS_PROTOCOL_VERSION,
    epoch: saved.epoch,
    sequence: saved.sequence,
    senderUserId: String(callerId),
    senderDeviceId,
    payload: saved.payload,
    createdAt: saved.createdAt,
  };

  const eventName =
    messageType === "commit"
      ? "e2ee:mls:commit"
      : messageType === "proposal"
        ? "e2ee:mls:proposal"
        : "e2ee:mls:message";

  for (const uid of participantUserIds) {
    io.to(String(uid)).emit(eventName, broadcastEvent);
  }

  return {
    isDuplicate: false,
    epoch: newEpoch,
    event: broadcastEvent,
    welcomesDelivered: welcomes.length,
  };
};

export const syncConversationEvents = async (
  callerId,
  mlsGroupId,
  { deviceId, afterEpoch = 0, afterSequence = 0, limit = 100 },
) => {
  await assertActiveOwnedDevice(callerId, deviceId);
  const conv = await mlsRepository.findConversationByMlsGroupId(mlsGroupId);
  if (!conv) {
    throw new ApiError(StatusCodes.NOT_FOUND, "MLS conversation not found.");
  }

  await assertConversationAuthorized(
    callerId,
    conv.conversationType,
    conv.conversationId,
  );

  const events = await mlsRepository.listHandshakeEventsAfter(mlsGroupId, {
    afterEpoch,
    afterSequence,
    limit,
  });

  return {
    mlsGroupId: conv.mlsGroupId,
    currentEpoch: conv.epoch,
    protocolVersion: conv.protocolVersion,
    events: events.map((ev) => ({
      id: String(ev._id),
      messageType: ev.messageType,
      epoch: ev.epoch,
      sequence: ev.sequence,
      senderUserId: String(ev.senderUserId),
      senderDeviceId: ev.senderDeviceId,
      payload: ev.payload,
      consumedKeyPackageRefs: ev.consumedKeyPackageRefs || [],
      createdAt: ev.createdAt,
    })),
  };
};

export const listPendingWelcomes = async (callerId, deviceId) => {
  await assertActiveOwnedDevice(callerId, deviceId);
  const welcomes = await mlsRepository.listPendingWelcomesForDevice(callerId, deviceId);
  return {
    deviceId,
    welcomes: welcomes.map((w) => ({
      welcomeId: String(w._id),
      conversationType: w.conversationType,
      conversationId: w.conversationId,
      mlsGroupId: w.mlsGroupId,
      epoch: w.epoch,
      sequence: w.sequence,
      senderUserId: String(w.senderUserId),
      senderDeviceId: w.senderDeviceId,
      payload: w.payload,
      protocolVersion: w.protocolVersion,
      createdAt: w.createdAt,
    })),
  };
};

export const ackWelcome = async (callerId, welcomeId, deviceId) => {
  await assertActiveOwnedDevice(callerId, deviceId);
  const updated = await mlsRepository.ackWelcomeForDevice(welcomeId, callerId, deviceId);
  if (!updated) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Pending MLS Welcome not found for this device.",
    );
  }
  return {
    acked: true,
    welcomeId: String(updated._id),
    ackedAt: updated.ackedAt,
  };
};

const mlsService = Object.freeze({
  buildCanonicalDmConversationId,
  getMlsCapabilitiesStatus,
  uploadKeyPackages,
  getKeyPackageCount,
  claimKeyPackages,
  initMlsConversation,
  getMlsConversationState,
  relayMlsMessage,
  syncConversationEvents,
  listPendingWelcomes,
  ackWelcome,
});

export default mlsService;
