/**
 * Message Report Service
 * Handles reporting users and associated messages for policy violations.
 */

import { StatusCodes } from "http-status-codes";
import * as userRepository from "../../../users/repositories/user.repository.js";
import * as messageRepository from "../../repositories/message.repository.js";
import * as reportRepository from "../../repositories/report.repository.js";
import ApiError from "../../../../shared/errors/api-error.js";
import { assertValidId } from "../../../../shared/utils/validators.js";
import { isBetween } from "../../utils/message-helpers.js";
import { REPORT_REASONS } from "../../constants/messages.constants.js";

export const reportUser = async (
  reporterId,
  reportedUserId,
  { reason, details, description, messageId } = {},
) => {
  assertValidId(reportedUserId, "user ID");

  if (reportedUserId.toString() === reporterId.toString()) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "You cannot report yourself.");
  }
  if (!REPORT_REASONS.includes(reason)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Please choose a valid reason.",
    );
  }
  const normalizedDetails =
    details !== undefined ? String(details).trim() : description !== undefined ? String(description).trim() : "";

  if (normalizedDetails.length > 500) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Details cannot exceed 500 characters.",
    );
  }

  const reported = await userRepository.existsById(reportedUserId);
  if (!reported) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  if (messageId) {
    assertValidId(messageId, "message ID");
    const m = await messageRepository.findByIdSelect(
      messageId,
      "senderId receiverId",
    );
    if (!m || !isBetween(m, reporterId, reportedUserId)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Invalid message for report.",
      );
    }
  }

  const recent = await reportRepository.exists({
    reporterId,
    reportedUserId,
    createdAt: { $gt: new Date(Date.now() - 24 * 3600_000) },
  });
  if (recent) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "You already reported this user in the last 24 hours.",
    );
  }

  const created = await reportRepository.create({
    reporterId,
    reportedUserId,
    messageId: messageId || undefined,
    reason,
    details: normalizedDetails || undefined,
  });

  return {
    report: {
      id: String(created._id),
      reason: created.reason,
      status: created.status,
      createdAt: created.createdAt,
    },
    message: "Report submitted. Thank you.",
  };
};

const messageReportService = {
  reportUser,
};

export default messageReportService;
