import fs from "fs";
import { StatusCodes } from "http-status-codes";
import * as messageRepository from "../../repositories/message.repository.js";
import { assertCanMessage } from "../../utils/chat-guard.js";
import { assertE2EEReady } from "../security/message-e2ee.service.js";
import { assertNotSpamming } from "../security/message-spam.service.js";
import { processAttachment } from "../attachments/message-attachment.service.js";
import { deliverMessage } from "../delivery/message-delivery.service.js";
import ApiError from "../../../../shared/errors/api-error.js";
import { assertValidId } from "../../../../shared/utils/validators.js";
import {
  isValidObjectId,
  toObjectId,
} from "../../../../shared/utils/object-id.util.js";
import { isBetween, formatMessage } from "../../utils/message-helpers.js";
import { attachLinkPreview } from "../../../../shared/utils/link-preview.js";
import { deleteAttachmentMedia } from "../../utils/message-cleanup.js";
import {
  parseBool,
  parseEncryptionVersion,
  assertValidAlgorithm,
  assertValidCipher,
  MAX_CIPHERTEXT_LENGTH,
  sanitizeAndValidateEnvelopes,
} from "../../utils/e2ee.js";
import { MAX_TEXT_LENGTH } from "../../constants/messages.constants.js";
import {
  trackActivity,
  recordDailyEngagement,
} from "../../../badges/services/achievement-engine.service.js";
import { recordStickerUsage } from "../../../stickers/services/sticker-marketplace.service.js";

export const sendMessage = async (
  senderId,
  receiverId,
  {
    text,
    clientId,
    isVoice,
    isVideo,
    duration,
    iv,
    replyTo: replyToId,
    encrypted,
    e2ee,
    encryptedMedia,
    encryptionVersion,
    keyEnvelopes,
    senderDeviceId,
    keyVersion,
    algorithm,
    isViewOnce,
    expiresAt,
    parentMessageId,
    gift,
    storyReply,
    sticker,
    messageType,
  } = {},
  file,
) => {
  assertValidId(receiverId, "receiver ID");

  if (receiverId.toString() === senderId.toString()) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "You cannot send a message to yourself.",
    );
  }

  let parsedGift = null;
  if (gift) {
    try {
      parsedGift = typeof gift === "string" ? JSON.parse(gift) : gift;
    } catch (_e) {}
  }

  let parsedSticker = null;
  if (sticker) {
    try {
      parsedSticker = typeof sticker === "string" ? JSON.parse(sticker) : sticker;
    } catch (_e) {}
  }

  const trimmedText = text?.trim();

  if (!trimmedText && !file && !parsedGift?.name && !parsedSticker?.url) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Message cannot be empty.");
  }

  const isEncryptedReq = parseBool(encrypted ?? e2ee);
  const isEncryptedMedia = parseBool(encryptedMedia);

  if (isEncryptedReq && file && !isEncryptedMedia) {
    if (file.path) fs.unlink(file.path, () => {});
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "End-to-end encrypted media is not supported. Please send media in standard mode or send text only.",
    );
  }

  if (isEncryptedMedia && (!isEncryptedReq || !file || !trimmedText)) {
    if (file?.path) fs.unlink(file.path, () => {});
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Encrypted media requires an encrypted metadata envelope and binary payload.",
    );
  }

  const wantsE2EE = isEncryptedReq && Boolean(trimmedText);
  const maxLen = wantsE2EE ? MAX_CIPHERTEXT_LENGTH : MAX_TEXT_LENGTH;

  if (trimmedText && trimmedText.length > maxLen) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      wantsE2EE
        ? "Message is too long."
        : `Message is too long (max ${MAX_TEXT_LENGTH} characters).`,
    );
  }
  const cleanIv = iv ? String(iv).trim() : iv;

  if (wantsE2EE) {
    assertValidCipher(trimmedText, cleanIv);
  }

  if (clientId) {
    const existing = await messageRepository.findOne({ senderId, clientId });
    if (existing) {
      return {
        status: StatusCodes.OK,
        payload: formatMessage(existing),
        message: "Message already sent.",
      };
    }
  }

  if (process.env.NODE_ENV !== "production") {
    console.log(
      "[send] running guards for sender:",
      senderId.toString(),
      "receiver:",
      receiverId.toString(),
      "wantsE2EE:",
      wantsE2EE,
    );
  }

  await assertCanMessage(senderId, receiverId);
  if (wantsE2EE) await assertE2EEReady(senderId, receiverId);
  await assertNotSpamming(
    senderId,
    receiverId,
    wantsE2EE ? undefined : trimmedText,
  );

  if (process.env.NODE_ENV !== "production") {
    console.log("[send] all guards passed for message send");
  }

  let replyTo;
  if (replyToId) {
    assertValidId(replyToId, "reply ID");
    const original = await messageRepository
      .findById(replyToId)
      .select("senderId receiverId isDeleted");
    if (
      !original ||
      original.isDeleted ||
      !isBetween(original, senderId, receiverId)
    ) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Cannot reply to this message.",
      );
    }
    replyTo = original._id;
  }

  const attachment = await processAttachment(file, {
    isVoice: parseBool(isVoice),
    isVideo: parseBool(isVideo),
    duration,
    encryptedMedia: isEncryptedMedia,
  });
  const {
    image: uploadedImage,
    file: uploadedFile,
    audio: uploadedAudio,
    video: uploadedVideo,
  } = attachment;

  const sanitizedEnvelopes = sanitizeAndValidateEnvelopes(keyEnvelopes, {
    senderId,
    receiverId,
    requireReceiverEnvelope: wantsE2EE && (Boolean(keyEnvelopes) || isEncryptedMedia),
  });

  const parsedEncryptionVersion = parseEncryptionVersion(encryptionVersion, wantsE2EE);
  const validatedAlgorithm = assertValidAlgorithm(algorithm, wantsE2EE);

  const isViewOnceReq = parseBool(isViewOnce);
  let explicitExpiry = null;
  if (expiresAt) {
    const exp = new Date(expiresAt);
    if (!isNaN(exp.getTime())) explicitExpiry = exp;
  }

  let result;
  try {
    result = await deliverMessage({
      senderId,
      receiverId,
      data: {
        text: trimmedText,
        clientId: clientId || undefined,
        image: uploadedImage || undefined,
        file: uploadedFile || undefined,
        audio: uploadedAudio || undefined,
        video: uploadedVideo || undefined,
        replyTo,
        ...(isViewOnceReq ? { isViewOnce: true } : {}),
        ...(explicitExpiry ? { expiresAt: explicitExpiry } : {}),
        ...(parentMessageId ? { parentMessageId } : {}),
        ...(storyReply ? { storyReply, messageType: messageType || "story_reply" } : {}),
        ...(parsedGift?.name
          ? { gift: parsedGift, messageType: "gift" }
          : {}),
        ...(parsedSticker?.url
          ? { sticker: parsedSticker, messageType: "sticker" }
          : {}),
        ...(wantsE2EE
          ? {
              e2ee: true,
              ...(isEncryptedMedia ? { encryptedMedia: true } : {}),
              encryptionVersion: parsedEncryptionVersion,
              iv: cleanIv,
              ...(senderDeviceId ? { senderDeviceId: String(senderDeviceId).trim().slice(0, 128) } : {}),
              ...(keyVersion != null && Number.isInteger(Number(keyVersion)) && Number(keyVersion) >= 1
                ? { keyVersion: Number(keyVersion) }
                : {}),
              ...(validatedAlgorithm ? { algorithm: validatedAlgorithm } : {}),
              ...(sanitizedEnvelopes.length > 0
                ? { keyEnvelopes: sanitizedEnvelopes }
                : {}),
            }
          : {}),
      },
    });
  } catch (error) {
    await deleteAttachmentMedia(attachment);

    if (error?.code === 11000 && clientId) {
      const existing = await messageRepository.findOne({ senderId, clientId });
      if (existing) {
        return {
          status: StatusCodes.OK,
          payload: formatMessage(existing),
          message: "Message already sent.",
        };
      }
    }
    throw error;
  }

  const { message, payload } = result;

  if (!wantsE2EE) attachLinkPreview(message);

  // Trigger achievement activity & sticker usage in background
  trackActivity(senderId, "messages_sent", 1);
  void import("../../../gifts/services/coin-economy.service.js")
    .then((economy) => economy.recordVerifiedMessageActivity(senderId))
    .catch((error) => console.warn("[CoinEconomy] Referral activity could not be checked:", error?.message || error));
  recordDailyEngagement(senderId);
  trackActivity(senderId, "conversations_started", 1, {
    distinctKey: String(receiverId),
  });
  trackActivity(senderId, "unique_users_interacted", 1, {
    distinctKey: String(receiverId),
  });
  if (
    message.image?.url ||
    message.file?.url ||
    message.audio?.url ||
    message.video?.url
  ) {
    trackActivity(senderId, "media_sent", 1);
  }
  if (replyTo) {
    trackActivity(senderId, "replies_sent", 1);
  }
  const stickerIdToRecord =
    parsedSticker?.stickerId || parsedSticker?._id || parsedSticker?.id;
  if (stickerIdToRecord) {
    recordStickerUsage(senderId, stickerIdToRecord, "direct");
    trackActivity(senderId, "stickers_sent", 1);
  }

  return {
    status: StatusCodes.CREATED,
    payload,
    message: "Message sent successfully.",
  };
};

const messageSendService = {
  sendMessage,
};

export default messageSendService;
