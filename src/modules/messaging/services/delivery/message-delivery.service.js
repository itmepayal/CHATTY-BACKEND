import * as messageRepository from "../../repositories/message.repository.js";
import { getExpiry } from "../../repositories/chat-setting.repository.js";
import {
  io,
  isUserOnline,
  isUserViewingChat,
  getPrivacy,
} from "../../../../infrastructure/socket/socket.js";
import {
  formatMessage,
  emitConversationUpdate,
  REPLY_SELECT,
} from "../../utils/message-helpers.js";
import { assertValidId } from "../../../../shared/utils/validators.js";
import { isBlockedEitherWay } from "../../../privacy/services/privacy.service.js";
import { getOrFetchPrivacy } from "../../../../infrastructure/socket/socket-state.js";
import User from "../../../users/models/users.model.js";
import Contact from "../../../contacts/models/contact.model.js";
import ApiError from "../../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";
import * as notificationService from "../../../notifications/services/notification.service.js";

export const deliverMessage = async ({ senderId, receiverId, data }) => {
  const online = isUserOnline(receiverId);

  const [viewing, expiresAt, receiverPrivacy, senderPrivacy] = await Promise.all([
    online ? isUserViewingChat(receiverId, senderId) : false,
    getExpiry(senderId, receiverId),
    getOrFetchPrivacy(receiverId),
    getOrFetchPrivacy(senderId),
  ]);

  const canSendReceipt =
    receiverPrivacy?.readReceipts !== false &&
    senderPrivacy?.readReceipts !== false;
  const seenNow = viewing && canSendReceipt;
  const now = new Date();

  User.findByIdAndUpdate(senderId, { lastSeen: now }).catch(() => {});

  const message = await messageRepository.create({
    senderId,
    receiverId,
    ...data,
    expiresAt: data?.expiresAt || expiresAt,
    status: seenNow ? "seen" : online ? "delivered" : "sent",
    deliveredAt: online ? now : undefined,
    seenAt: seenNow ? now : undefined,
    receiverReadAt: viewing ? now : undefined,
  });

  await message.populate("replyTo", REPLY_SELECT);
  const payload = formatMessage(message);

  console.log(
    `[delivery] message ${message._id} saved (status: ${message.status}). Broadcasting to receiver ${receiverId} and sender ${senderId}`,
  );

  const isReceiverLocked = (receiverPrivacy?.lockedChats || [])
    .map(String)
    .includes(String(senderId));

  if (isReceiverLocked) {
    const redactedPayload = {
      id: payload.id,
      _id: payload.id,
      senderId: payload.senderId,
      receiverId: payload.receiverId,
      isLocked: true,
      status: payload.status,
      createdAt: payload.createdAt,
      updatedAt: payload.updatedAt,
    };
    io.to(receiverId.toString()).emit("newMessage", redactedPayload);
  } else {
    io.to(receiverId.toString()).emit("newMessage", payload);
  }

  if (senderId.toString() !== receiverId.toString()) {
    io.to(senderId.toString()).emit("newMessage", payload);
  }

  if (payload.gift?.name) {
    io.to(receiverId.toString()).emit("message:gift:received", payload);
    io.to(senderId.toString()).emit("message:gift:send", payload);
  }

  if (seenNow) {
    io.to(senderId.toString()).emit("messagesSeen", {
      messageIds: [message._id],
      seenBy: receiverId,
      seenAt: now,
    });
  }

  if (!viewing) {
    try {
      const senderUser = await User.findById(senderId).select("fullName username").lean();
      const senderName = senderUser?.fullName || senderUser?.username || "Someone";
      const isE2EE = Boolean(data?.e2ee || data?.encrypted);
      let notifType = "message_received";
      let title = isE2EE ? "New message" : senderName;
      let body = isE2EE ? "You received a new encrypted message." : "New message";

      let notifCategory = "message";

      if (data?.storyReply || data?.messageType === "story_reply") {
        notifType = "story_reply";
        notifCategory = "story";
        title = isE2EE ? "New story reply" : `${senderName} replied to your story`;
        body = isE2EE
          ? "You received a new encrypted reply to your story."
          : data?.text
            ? data.text.length > 80
              ? `${data.text.slice(0, 80)}…`
              : data.text
            : "Replied to your story";
      } else if (data?.replyTo) {
        notifType = "message_reply";
        title = isE2EE ? "New message" : `${senderName} replied to your message`;
      } else if (!isE2EE && typeof data?.text === "string" && data.text.includes("@")) {
        const receiverUser = await User.findById(receiverId).select("username").lean();
        if (
          receiverUser?.username &&
          new RegExp(`@${receiverUser.username}\\b`, "i").test(data.text)
        ) {
          notifType = "message_mention";
          title = `${senderName} mentioned you`;
        }
      }

      if (notifType !== "story_reply") {
        if (isE2EE) {
          if (data?.encryptedMedia || data?.image?.url || data?.video?.url || data?.audio?.url || data?.file?.url) {
            notifType = "media_received";
          }
          title = "New message";
          body = "You received a new encrypted message.";
        } else if (data?.image?.url) {
          notifType = "media_received";
          body = "Sent a photo";
        } else if (data?.video?.url) {
          notifType = "media_received";
          body = "Sent a video";
        } else if (data?.audio?.url) {
          notifType = "media_received";
          body = "Sent a voice message";
        } else if (data?.file?.url) {
          notifType = "media_received";
          body = "Sent an attachment";
        } else if (data?.sticker?.url) {
          notifType = "media_received";
          body = "Sent a sticker";
        } else if (data?.location?.lat != null) {
          notifType = "location_shared";
          body = "Shared live location";
        } else if (data?.gift?.name) {
          notifType = "gift_received";
          body = `Sent you a gift: ${data.gift.icon || "🎁"} ${data.gift.name}`;
        } else if (data?.text) {
          body = data.text.length > 80 ? `${data.text.slice(0, 80)}…` : data.text;
        }
      }

      if (isReceiverLocked) {
        notificationService
          .dispatchNotification({
            recipientId: receiverId,
            senderId,
            category: "message",
            type: "message_received",
            title: "Locked Chat",
            body: "You received a new message.",
            dedupKey: `dm_${String(message._id)}`,
            isActiveViewer: Boolean(viewing),
            data: {
              conversationId: String(senderId),
              peerId: String(senderId),
              messageId: String(message._id),
              isE2EE,
              isLocked: true,
            },
          })
          .catch((e) => console.error("[deliverMessage] notification dispatch error:", e?.message));
      } else {
        notificationService
          .dispatchNotification({
            recipientId: receiverId,
            senderId,
            category: notifCategory,
            type: notifType,
            title,
            body,
            dedupKey: `dm_${String(message._id)}`,
            isActiveViewer: Boolean(viewing),
            data: {
              conversationId: String(senderId),
              peerId: String(senderId),
              messageId: String(message._id),
              isE2EE,
            },
          })
          .catch((e) => console.error("[deliverMessage] notification dispatch error:", e?.message));
      }
    } catch (_err) {}
  }

  await Promise.all([
    emitConversationUpdate(receiverId, senderId),
    emitConversationUpdate(senderId, receiverId),
  ]);

  return { message, payload };
};

export const markMessagesSeen = async (userId, otherUserId) => {
  assertValidId(otherUserId, "user ID");

  const isMutual = await Contact.isMutualContact(userId, otherUserId);
  if (!isMutual) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "You must become contacts before sending messages.",
    );
    err.code = "CONTACT_NOT_ACCEPTED";
    throw err;
  }

  const [blocked, myPriv, otherPriv] = await Promise.all([
    isBlockedEitherWay(userId, otherUserId),
    getOrFetchPrivacy(userId),
    getOrFetchPrivacy(otherUserId),
  ]);
  const canReceipt =
    !blocked &&
    myPriv?.readReceipts !== false &&
    otherPriv?.readReceipts !== false;

  const unseen = await messageRepository
    .find({
      senderId: otherUserId,
      receiverId: userId,
      receiverReadAt: null,
      isDeleted: { $ne: true },
    })
    .select("_id");

  const ids = unseen.map((m) => m._id);
  let markedCount = 0;

  if (ids.length) {
    const now = new Date();
    console.log(
      `[delivery] markMessagesSeen: user ${userId} marked ${ids.length} messages from ${otherUserId} as seen`,
    );

    if (canReceipt) {
      const updateResult = await messageRepository.updateMany(
        { _id: { $in: ids }, receiverReadAt: null },
        [
          {
            $set: {
              status: "seen",
              seenAt: now,
              receiverReadAt: now,
              deliveredAt: { $ifNull: ["$deliveredAt", now] },
            },
          },
        ],
      );
      markedCount = Number(
        updateResult?.modifiedCount ?? updateResult?.nModified ?? 0,
      );

      if (markedCount > 0) {
        const seenPayload = {
          messageIds: ids,
          seenBy: userId,
          seenAt: now,
        };

        io.to(otherUserId.toString()).emit("messagesSeen", seenPayload);
        io.to(userId.toString()).emit("messagesSeen", seenPayload);
      }
    } else {
      const updateResult = await messageRepository.updateMany(
        { _id: { $in: ids }, receiverReadAt: null },
        { $set: { receiverReadAt: now } },
      );
      markedCount = Number(
        updateResult?.modifiedCount ?? updateResult?.nModified ?? 0,
      );
    }
  }

  await Promise.all([
    emitConversationUpdate(userId, otherUserId),
    emitConversationUpdate(otherUserId, userId),
  ]);

  return {
    count: markedCount,
    conversationId: otherUserId.toString(),
    unreadCount: 0,
    message: "Messages marked as seen.",
  };
};

const messageDeliveryService = {
  deliverMessage,
  markMessagesSeen,
};

export default messageDeliveryService;
