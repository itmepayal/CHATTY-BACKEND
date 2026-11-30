import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import Message from "../../messaging/models/message.model.js";
import Report from "../../messaging/models/report.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import { changeUserStatus } from "../users/admin-users.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import {
  userHasPermission,
  PERMISSIONS,
} from "../permissions/permissions.constants.js";
import { isAdminAccount } from "../rbac/permission.service.js";

const REPORT_STATUSES = [
  "pending",
  "under_review",
  "reviewed",
  "dismissed",
  "action_taken",
];
const REPORT_TERMINAL_STATUSES = new Set(["dismissed", "action_taken"]);
const AI_FLAG_STATUSES = ["flagged", "reviewed", "dismissed", "action_taken"];

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const assertNotSelfModeration = (actorId, ids = [], entityLabel = "record") => {
  const actor = String(actorId || "");
  if (!actor) return;
  for (const id of ids) {
    if (!id) continue;
    const raw = typeof id === "object" && id._id ? String(id._id) : String(id);
    if (raw === actor) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        `You cannot moderate or adjudicate a ${entityLabel} involving your own account.`,
      );
    }
  }
};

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

export const escalateSchema = z.object({
  reason: z.string().trim().min(3, "Escalation reason must be at least 3 characters.").max(500),
});

export const reopenReportSchema = z.object({
  reason: z.string().trim().min(3, "Reopen reason must be at least 3 characters.").max(500),
});

export const updateAiReportSchema = z.object({
  status: z.enum(["flagged", "reviewed", "dismissed", "action_taken"]),
  note: z.string().trim().max(500).optional(),
  actionTaken: z.enum(["none", "warning", "suspend", "ban"]).optional(),
});

export const listReports = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const {
    status = "",
    reason = "",
    assignedTo = "",
    escalated = "",
    search = "",
  } = req.query;

  const filter = {};
  if (status) {
    if (!REPORT_STATUSES.includes(String(status))) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report status filter.");
    }
    filter.status = String(status);
  }
  if (reason) filter.reason = String(reason);
  if (escalated === "true" || escalated === true) {
    filter.escalated = true;
  } else if (escalated === "false") {
    filter.escalated = false;
  }

  if (assignedTo === "unassigned") {
    filter.assignedTo = null;
  } else if (assignedTo === "me") {
    filter.assignedTo = req.user._id || req.user.id;
  } else if (assignedTo) {
    if (!isValidObjectId(assignedTo)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid assignee filter.");
    }
    filter.assignedTo = assignedTo;
  }

  const cleanSearch = String(search || "").trim();
  if (cleanSearch) {
    const safeRegex = new RegExp(escapeRegex(cleanSearch), "i");
    const matchedUsers = await User.find({
      $or: [
        { fullName: safeRegex },
        { email: safeRegex },
        { username: safeRegex },
      ],
    })
      .select("_id")
      .limit(200)
      .lean();
    const userIds = matchedUsers.map((u) => u._id);

    filter.$or = [
      { details: safeRegex },
      { reason: safeRegex },
      { resolutionNote: safeRegex },
      ...(userIds.length > 0
        ? [
            { reporterId: { $in: userIds } },
            { reportedUserId: { $in: userIds } },
          ]
        : []),
    ];
  }

  const [items, total, statusStats, escalatedCount] = await Promise.all([
    Report.find(filter)
      .sort({ escalated: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("reporterId", "fullName email username avatar")
      .populate("reportedUserId", "fullName email username avatar status")
      .populate("assignedTo", "fullName email")
      .populate("resolvedBy", "fullName email")
      .populate("escalatedBy", "fullName email")
      .lean(),
    Report.countDocuments(filter),
    Report.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    Report.countDocuments({
      escalated: true,
      status: { $in: ["pending", "under_review", "reviewed"] },
    }),
  ]);

  const summary = {
    pending: 0,
    under_review: 0,
    reviewed: 0,
    dismissed: 0,
    action_taken: 0,
    ...Object.fromEntries(statusStats.map((s) => [s._id, s.count])),
    escalated: escalatedCount,
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map((r) => ({ ...r, id: String(r._id) })),
      summary,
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
    .populate("escalatedBy", "fullName email adminRole")
    .lean();

  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  const targetUserId = report.reportedUserId?._id || report.reportedUserId;
  const [priorReportsCount, moderationHistory, messageMeta] = await Promise.all([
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
      .limit(25)
      .lean(),
    // Zero-Knowledge E2EE Safeguard: read metadata flags only, never query text/ciphertext/iv/keys
    report.messageId
      ? Message.findById(report.messageId)
          .select("_id e2ee messageType createdAt")
          .lean()
      : null,
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      report: { ...report, id: String(report._id) },
      priorReportsCount,
      moderationHistory,
      messageRef: messageMeta
        ? {
            id: String(messageMeta._id),
            e2ee: Boolean(messageMeta.e2ee),
            messageType: messageMeta.messageType || "message",
            createdAt: messageMeta.createdAt,
            contentAccess: "withheld_under_e2ee_zero_knowledge",
          }
        : null,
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
  const actorId = req.user._id || req.user.id;
  const assignee =
    req.body.assignedTo === undefined || req.body.assignedTo === ""
      ? actorId
      : req.body.assignedTo;

  if (assignee !== null && !isValidObjectId(assignee)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid assignee user ID.");
  }

  const report = await Report.findById(reportId);
  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  assertNotSelfModeration(
    actorId,
    [report.reporterId, report.reportedUserId],
    "report",
  );

  if (REPORT_TERMINAL_STATUSES.has(report.status)) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Closed reports cannot be reassigned unless reopened by a Super Admin.",
    );
  }

  if (assignee !== null) {
    const targetAdmin = await User.findById(assignee)
      .select("_id status role adminRole adminRoles")
      .lean();
    if (!targetAdmin || targetAdmin.status !== "active" || !isAdminAccount(targetAdmin)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Assignee must be an active administrator account.",
      );
    }
  }

  const previousState = {
    assignedTo: report.assignedTo ? String(report.assignedTo) : null,
    status: report.status,
  };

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
    previousState,
    newState: {
      assignedTo: assignee ? String(assignee) : null,
      status: report.status,
    },
    metadata: {
      assignedTo: assignee ? String(assignee) : null,
      status: report.status,
    },
  });

  emitAdminEvent("admin:moderation", "admin:report:updated", {
    reportId: String(reportId),
    status: report.status,
    assignedTo: assignee ? String(assignee) : null,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { report: { ...report.toObject(), id: String(report._id) } },
    "Report assignment updated.",
  ).send(res);
});

export const resolveReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report ID.");
  }

  const actorId = req.user._id || req.user.id;
  const report = await Report.findById(reportId);
  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  assertNotSelfModeration(
    actorId,
    [report.reporterId, report.reportedUserId],
    "report",
  );

  const { status, resolutionNote = "", actionTaken = "none" } = req.body;

  if (REPORT_TERMINAL_STATUSES.has(report.status)) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Report is already finalized (${report.status}). A Super Admin must reopen it before modifying its decision.`,
    );
  }

  if (status === "pending" && report.status !== "pending") {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Reports under review or resolved cannot transition directly back to pending.",
    );
  }

  if (status === "action_taken" && actionTaken === "none") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Select an enforcement action (warning, suspend, ban, etc.) when marking status as Action Taken.",
    );
  }

  if (status === "dismissed" && actionTaken !== "none") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Dismissed reports cannot include a punitive enforcement action.",
    );
  }

  // Enforce granular user suspension/ban permission if triggering account action
  if (
    actionTaken === "suspend" &&
    !userHasPermission(req.user, PERMISSIONS.USERS_SUSPEND)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Missing permission (users.suspend) for suspension action.",
    );
  }
  if (actionTaken === "ban" && !userHasPermission(req.user, PERMISSIONS.USERS_BAN)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Missing permission (users.ban) for ban action.",
    );
  }

  const previousState = {
    status: report.status,
    actionTaken: report.actionTaken,
    resolutionNote: report.resolutionNote,
  };

  if (
    (actionTaken === "suspend" || actionTaken === "ban") &&
    report.reportedUserId
  ) {
    await changeUserStatus({
      req,
      userId: String(report.reportedUserId),
      nextStatus: actionTaken === "ban" ? "banned" : "suspended",
      reason: resolutionNote || `Action taken from moderation report ${reportId}`,
      terminateSessions: true,
    });
  }

  report.status = status;
  report.resolutionNote = resolutionNote || null;
  report.actionTaken = actionTaken;
  if (["reviewed", "dismissed", "action_taken"].includes(status)) {
    report.resolvedBy = actorId;
    report.resolvedAt = new Date();
  }
  await report.save();

  await recordAuditLog({
    req,
    action: "moderation.resolve",
    targetType: "report",
    targetId: String(reportId),
    reason: resolutionNote,
    previousState,
    newState: { status, actionTaken, resolutionNote: resolutionNote || null },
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

export const escalateReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report ID.");
  }

  const actorId = req.user._id || req.user.id;
  const report = await Report.findById(reportId);
  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  assertNotSelfModeration(
    actorId,
    [report.reporterId, report.reportedUserId],
    "report",
  );

  if (REPORT_TERMINAL_STATUSES.has(report.status)) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Finalized reports cannot be escalated without reopening first.",
    );
  }

  const previousState = {
    escalated: report.escalated,
    status: report.status,
  };

  report.escalated = true;
  report.escalatedAt = new Date();
  report.escalatedBy = actorId;
  report.escalationReason = req.body.reason;
  if (report.status === "pending") {
    report.status = "under_review";
  }
  await report.save();

  await recordAuditLog({
    req,
    action: "moderation.escalate",
    targetType: "report",
    targetId: String(reportId),
    reason: req.body.reason,
    previousState,
    newState: {
      escalated: true,
      status: report.status,
      escalationReason: report.escalationReason,
    },
  });

  emitAdminEvent("admin:moderation", "admin:report:updated", {
    reportId: String(reportId),
    status: report.status,
    escalated: true,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { report: { ...report.toObject(), id: String(report._id) } },
    "Report escalated for senior review.",
  ).send(res);
});

export const reopenReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report ID.");
  }

  const actorId = req.user._id || req.user.id;
  const report = await Report.findById(reportId);
  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");
  }

  const previousState = {
    status: report.status,
    actionTaken: report.actionTaken,
    resolvedAt: report.resolvedAt,
  };

  report.status = "under_review";
  report.resolvedBy = null;
  report.resolvedAt = null;
  report.reopenedCount = (report.reopenedCount || 0) + 1;
  report.assignedTo = report.assignedTo || actorId;
  await report.save();

  await recordAuditLog({
    req,
    action: "moderation.reopen",
    targetType: "report",
    targetId: String(reportId),
    reason: req.body.reason,
    previousState,
    newState: { status: report.status, reopenedCount: report.reopenedCount },
  });

  emitAdminEvent("admin:moderation", "admin:report:updated", {
    reportId: String(reportId),
    status: report.status,
    reopenedCount: report.reopenedCount,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { report: { ...report.toObject(), id: String(report._id) } },
    "Report reopened to Under Review.",
  ).send(res);
});

export const listAiModerationReports = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const {
    status = "",
    category = "",
    severity = "",
    escalated = "",
    search = "",
  } = req.query;

  const filter = {};
  if (status) {
    if (!AI_FLAG_STATUSES.includes(String(status))) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid AI flag status filter.");
    }
    filter.status = String(status);
  }
  if (category) filter.category = String(category);
  if (severity) filter.severity = String(severity);
  if (escalated === "true" || escalated === true) {
    filter.escalated = true;
  }

  const cleanSearch = String(search || "").trim();
  if (cleanSearch) {
    const safeRegex = new RegExp(escapeRegex(cleanSearch), "i");
    const matchedUsers = await User.find({
      $or: [
        { fullName: safeRegex },
        { email: safeRegex },
        { username: safeRegex },
      ],
    })
      .select("_id")
      .limit(200)
      .lean();
    const userIds = matchedUsers.map((u) => u._id);

    filter.$or = [
      { category: safeRegex },
      { details: safeRegex },
      { matchedSignals: safeRegex },
      { resolutionNote: safeRegex },
      ...(userIds.length > 0
        ? [{ flaggedBy: { $in: userIds } }, { targetUserId: { $in: userIds } }]
        : []),
    ];
  }

  const [items, total, statusStats, escalatedCount] = await Promise.all([
    AIModerationReport.find(filter)
      .sort({ escalated: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("flaggedBy", "fullName email username avatar")
      .populate("targetUserId", "fullName email username avatar status")
      .populate("reviewedBy", "fullName email")
      .populate("escalatedBy", "fullName email")
      .lean(),
    AIModerationReport.countDocuments(filter),
    AIModerationReport.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    AIModerationReport.countDocuments({
      escalated: true,
      status: { $in: ["flagged", "reviewed"] },
    }),
  ]);

  const summary = {
    flagged: 0,
    reviewed: 0,
    dismissed: 0,
    action_taken: 0,
    ...Object.fromEntries(statusStats.map((s) => [s._id, s.count])),
    escalated: escalatedCount,
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map((r) => ({ ...r, id: String(r._id) })),
      summary,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "AI moderation reports fetched.",
  ).send(res);
});

export const getAiModerationReportDetails = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid AI report ID.");
  }

  const report = await AIModerationReport.findById(reportId)
    .populate("flaggedBy", "fullName email username avatar status")
    .populate("targetUserId", "fullName email username avatar status statusReason")
    .populate("reviewedBy", "fullName email adminRole")
    .populate("escalatedBy", "fullName email adminRole")
    .lean();

  if (!report) {
    throw new ApiError(StatusCodes.NOT_FOUND, "AI moderation report not found.");
  }

  const targetUserId = report.targetUserId?._id || report.targetUserId;
  const [priorFlagsCount, moderationHistory] = await Promise.all([
    targetUserId
      ? AIModerationReport.countDocuments({
          targetUserId,
          _id: { $ne: report._id },
        })
      : 0,
    AdminAuditLog.find({ targetType: "ai_report", targetId: String(report._id) })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      report: { ...report, id: String(report._id) },
      priorFlagsCount,
      moderationHistory,
      e2eeNotice:
        "AI Safety Flags store deterministic risk metadata only. Private encrypted message contents and keys are never decrypted or stored.",
    },
    "AI moderation report details fetched.",
  ).send(res);
});

export const updateAiModerationReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid AI report ID.");
  }

  const actorId = req.user._id || req.user.id;
  const existing = await AIModerationReport.findById(reportId);
  if (!existing) {
    throw new ApiError(StatusCodes.NOT_FOUND, "AI moderation report not found.");
  }

  assertNotSelfModeration(
    actorId,
    [existing.flaggedBy, existing.targetUserId],
    "AI safety flag",
  );

  const { status, note = "", actionTaken = "none" } = req.body;

  if (REPORT_TERMINAL_STATUSES.has(existing.status)) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `AI safety flag is already finalized (${existing.status}).`,
    );
  }

  if (status === "flagged" && existing.status !== "flagged") {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Reviewed AI flags cannot transition directly back to flagged.",
    );
  }

  if (status === "action_taken" && actionTaken === "none") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Select an enforcement action (warning, suspend, or ban) when marking as Action Taken.",
    );
  }

  if (status === "dismissed" && actionTaken !== "none") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Dismissed AI safety flags cannot include a punitive enforcement action.",
    );
  }

  if (
    actionTaken === "suspend" &&
    !userHasPermission(req.user, PERMISSIONS.USERS_SUSPEND)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Missing permission (users.suspend) for suspension action.",
    );
  }
  if (actionTaken === "ban" && !userHasPermission(req.user, PERMISSIONS.USERS_BAN)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Missing permission (users.ban) for ban action.",
    );
  }

  const targetUserId = existing.targetUserId || existing.flaggedBy;
  if ((actionTaken === "suspend" || actionTaken === "ban") && targetUserId) {
    await changeUserStatus({
      req,
      userId: String(targetUserId),
      nextStatus: actionTaken === "ban" ? "banned" : "suspended",
      reason: note || `Action taken from AI safety flag ${reportId}`,
      terminateSessions: true,
    });
  }

  const previousState = {
    status: existing.status,
    actionTaken: existing.actionTaken,
    resolutionNote: existing.resolutionNote,
  };

  existing.status = status;
  existing.actionTaken = actionTaken;
  existing.resolutionNote = note ? String(note).slice(0, 500) : null;
  if (["reviewed", "dismissed", "action_taken"].includes(status)) {
    existing.reviewedBy = actorId;
    existing.reviewedAt = new Date();
  }
  await existing.save();

  await recordAuditLog({
    req,
    action: "moderation.ai_resolve",
    targetType: "ai_report",
    targetId: String(reportId),
    reason: note || null,
    previousState,
    newState: { status, actionTaken, resolutionNote: existing.resolutionNote },
    metadata: { status, actionTaken },
  });

  emitAdminEvent("admin:moderation", "admin:ai_report:updated", {
    reportId: String(reportId),
    status: existing.status,
    actionTaken,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { report: { ...existing.toObject(), id: String(existing._id) } },
    "AI moderation report updated.",
  ).send(res);
});

export const escalateAiModerationReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid AI report ID.");
  }

  const actorId = req.user._id || req.user.id;
  const doc = await AIModerationReport.findById(reportId);
  if (!doc) {
    throw new ApiError(StatusCodes.NOT_FOUND, "AI moderation report not found.");
  }

  assertNotSelfModeration(
    actorId,
    [doc.flaggedBy, doc.targetUserId],
    "AI safety flag",
  );

  if (REPORT_TERMINAL_STATUSES.has(doc.status)) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Finalized AI safety flags cannot be escalated.",
    );
  }

  doc.escalated = true;
  doc.escalatedAt = new Date();
  doc.escalatedBy = actorId;
  doc.escalationReason = req.body.reason;
  if (doc.status === "flagged") {
    doc.status = "reviewed";
  }
  await doc.save();

  await recordAuditLog({
    req,
    action: "moderation.ai_escalate",
    targetType: "ai_report",
    targetId: String(reportId),
    reason: req.body.reason,
    newState: { escalated: true, status: doc.status },
  });

  emitAdminEvent("admin:moderation", "admin:ai_report:updated", {
    reportId: String(reportId),
    status: doc.status,
    escalated: true,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { report: { ...doc.toObject(), id: String(doc._id) } },
    "AI safety flag escalated.",
  ).send(res);
});
