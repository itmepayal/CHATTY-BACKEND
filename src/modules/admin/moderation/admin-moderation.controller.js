import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Report from "../../messaging/models/report.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import { changeUserStatus } from "../users/admin-users.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { userHasPermission, PERMISSIONS } from "../permissions/permissions.constants.js";

export const updateReportSchema = z.object({
  status: z.enum(["pending", "under_review", "reviewed", "dismissed", "action_taken"]),
  resolutionNote: z.string().trim().max(1000).optional(),
  actionTaken: z
    .enum(["none", "warning", "suspend", "ban", "group_suspend", "content_removed"])
    .optional(),
});

export const assignReportSchema = z.object({
  assignedTo: z.string().trim().optional().nullable(),
});

export const updateAiReportSchema = z.object({
  status: z.enum(["flagged", "reviewed", "dismissed", "action_taken"]),
  note: z.string().trim().max(500).optional(),
});

export const listReports = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const { status = "", reason = "" } = req.query;

  const filter = {};
  if (status) filter.status = status;
  if (reason) filter.reason = reason;

  const [items, total, statusStats] = await Promise.all([
    Report.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("reporterId", "fullName email username avatar")
      .populate("reportedUserId", "fullName email username avatar status")
      .populate("assignedTo", "fullName email")
      .populate("resolvedBy", "fullName email")
      .lean(),
    Report.countDocuments(filter),
    Report.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map((r) => ({ ...r, id: String(r._id) })),
      summary: Object.fromEntries(statusStats.map((s) => [s._id, s.count])),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Moderation reports fetched.",
  ).send(res);
});

export const getReportDetails = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report ID.");
  }

  const report = await Report.findById(reportId)
    .populate("reporterId", "fullName email username avatar status")
    .populate("reportedUserId", "fullName email username avatar status statusReason")
    .populate("assignedTo", "fullName email adminRole")
    .populate("resolvedBy", "fullName email adminRole")
    .lean();

  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  const targetUserId = report.reportedUserId?._id || report.reportedUserId;
  const [priorReportsCount, moderationHistory] = await Promise.all([
    targetUserId
      ? Report.countDocuments({ reportedUserId: targetUserId, _id: { $ne: report._id } })
      : 0,
    AdminAuditLog.find({
      $or: [
        { targetType: "report", targetId: String(report._id) },
        ...(targetUserId ? [{ targetType: "user", targetId: String(targetUserId) }] : []),
      ],
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  // Notice: messageId metadata reference may exist, but never decrypt/query encrypted ciphertext
  return new ApiResponse(
    StatusCodes.OK,
    {
      report: { ...report, id: String(report._id) },
      priorReportsCount,
      moderationHistory,
      e2eeNotice:
        "E2EE private conversation ciphertext and encryption keys are never exposed in moderation view.",
    },
    "Report details fetched.",
  ).send(res);
});

export const assignReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report ID.");
  }
  const assignee = req.body.assignedTo === undefined
    ? req.user._id || req.user.id
    : req.body.assignedTo;

  if (assignee !== null && !isValidObjectId(assignee)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid assignee user ID.");
  }

  const report = await Report.findById(reportId);
  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  report.assignedTo = assignee;
  if (assignee && report.status === "pending") {
    report.status = "under_review";
  }
  await report.save();

  await recordAuditLog({
    req,
    action: "moderation.assign",
    targetType: "report",
    targetId: String(reportId),
    metadata: { assignedTo: assignee ? String(assignee) : null, status: report.status },
  });

  emitAdminEvent("admin:moderation", "admin:report:updated", {
    reportId: String(reportId),
    status: report.status,
  });

  return new ApiResponse(StatusCodes.OK, { report }, "Report assignment updated.").send(res);
});

export const resolveReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report ID.");
  }

  const report = await Report.findById(reportId);
  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  const { status, resolutionNote = "", actionTaken = "none" } = req.body;

  // Enforce granular user suspension/ban permission if triggering account action
  if (actionTaken === "suspend" && !userHasPermission(req.user, PERMISSIONS.USERS_SUSPEND)) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Missing permission (users.suspend) for suspension action.");
  }
  if (actionTaken === "ban" && !userHasPermission(req.user, PERMISSIONS.USERS_BAN)) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Missing permission (users.ban) for ban action.");
  }

  report.status = status;
  report.resolutionNote = resolutionNote || null;
  report.actionTaken = actionTaken;
  if (["reviewed", "dismissed", "action_taken"].includes(status)) {
    report.resolvedBy = req.user._id || req.user.id;
    report.resolvedAt = new Date();
  }
  await report.save();

  if ((actionTaken === "suspend" || actionTaken === "ban") && report.reportedUserId) {
    await changeUserStatus({
      req,
      userId: String(report.reportedUserId),
      nextStatus: actionTaken === "ban" ? "banned" : "suspended",
      reason: resolutionNote || `Action taken from moderation report ${reportId}`,
      terminateSessions: true,
    });
  }

  await recordAuditLog({
    req,
    action: "moderation.resolve",
    targetType: "report",
    targetId: String(reportId),
    reason: resolutionNote,
    metadata: { status, actionTaken },
  });

  emitAdminEvent("admin:moderation", "admin:report:updated", {
    reportId: String(reportId),
    status: report.status,
    actionTaken,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { report: { ...report.toObject(), id: String(report._id) } },
    "Moderation report updated.",
  ).send(res);
});

export const listAiModerationReports = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const { status = "", category = "" } = req.query;

  const filter = {};
  if (status) filter.status = status;
  if (category) filter.category = category;

  const [items, total] = await Promise.all([
    AIModerationReport.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("flaggedBy", "fullName email")
      .populate("targetUserId", "fullName email status")
      .lean(),
    AIModerationReport.countDocuments(filter),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map((r) => ({ ...r, id: String(r._id) })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    },
    "AI moderation reports fetched.",
  ).send(res);
});

export const updateAiModerationReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid AI report ID.");
  }
  const doc = await AIModerationReport.findByIdAndUpdate(
    reportId,
    { $set: { status: req.body.status } },
    { new: true },
  ).lean();
  if (!doc) {
    throw new ApiError(StatusCodes.NOT_FOUND, "AI moderation report not found.");
  }

  await recordAuditLog({
    req,
    action: "moderation.ai_resolve",
    targetType: "ai_report",
    targetId: String(reportId),
    reason: req.body.note || null,
    metadata: { status: req.body.status },
  });

  return new ApiResponse(StatusCodes.OK, { report: doc }, "AI moderation report updated.").send(res);
});
