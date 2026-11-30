import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Group from "../../groups/models/group.model.js";
import SecurityEvent from "../security/models/security-event.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import * as groupsService from "./admin-groups.service.js";

export const suspendGroupSchema = z.object({
  reason: z.string().trim().min(3, "Reason is required.").max(500),
});

export const restoreGroupSchema = z.object({
  reason: z.string().trim().min(3).max(500).optional(),
});

export const archiveGroupSchema = z.object({
  reason: z.string().trim().min(3, "Archive reason is required.").max(500),
});

export const deleteGroupSchema = z.object({
  reason: z.string().trim().min(3, "Deletion reason is required.").max(500),
  confirmName: z.string().trim().max(100).optional(),
  hardDelete: z.boolean().optional().default(false),
});

export const restrictGroupSchema = z.object({
  disableInvites: z.boolean().optional().default(false),
  disableMemberAdd: z.boolean().optional().default(false),
  restrictMetadataEdit: z.boolean().optional().default(false),
  restrictRoleChanges: z.boolean().optional().default(false),
  restrictMessaging: z.boolean().optional().default(false),
  reason: z.string().trim().min(3, "Restriction reason is required.").max(500),
});

export const updateConfigSchema = z.object({
  name: z.string().trim().min(2).max(50).optional(),
  description: z.string().trim().max(500).optional(),
  groupType: z.enum(["private", "public"]).optional(),
  visibility: z.enum(["private", "public", "hidden"]).optional(),
  whoCanPin: z.enum(["all", "admins"]).optional(),
  mentionAllPermission: z.enum(["everyone", "admins_only", "disabled"]).optional(),
  permissions: z
    .object({
      whoCanAddMembers: z.enum(["all", "admins", "owner"]).optional(),
      whoCanEditInfo: z.enum(["all", "admins", "owner"]).optional(),
      whoCanSendMessages: z.enum(["all", "admins"]).optional(),
      whoCanInvite: z.enum(["all", "admins", "owner"]).optional(),
    })
    .optional(),
  reason: z.string().trim().max(500).optional(),
});

export const memberReasonSchema = z.object({
  reason: z.string().trim().min(3).max(500).optional().default("Administrative governance action"),
});

export const memberRoleSchema = z.object({
  role: z.enum(["admin", "member"]),
  reason: z.string().trim().min(3).max(500).optional().default("Role updated by administrator"),
});

export const transferOwnershipSchema = z.object({
  newOwnerId: z.string().trim().min(1),
  reason: z.string().trim().min(3, "Transfer reason is required.").max(500),
});

export const bulkGroupsSchema = z.object({
  groupIds: z.array(z.string().trim().min(1)).min(1).max(50),
  action: z.enum(["suspend", "restore", "archive"]),
  reason: z.string().trim().min(3, "Reason is required for bulk actions.").max(500),
});

export const moderationUpdateSchema = z.object({
  status: z.enum(["pending", "under_review", "reviewed", "dismissed", "action_taken"]).optional(),
  assignedTo: z.string().trim().nullable().optional(),
  resolutionNote: z.string().trim().max(1000).optional(),
  actionTaken: z
    .enum(["none", "warning", "suspend", "ban", "group_suspend", "content_removed"])
    .nullable()
    .optional(),
});

export const getGroupsSummary = asyncHandler(async (req, res) => {
  const { range = "30d", startDate, endDate } = req.query;
  const data = await groupsService.getGroupsSummary({ range, startDate, endDate });
  return new ApiResponse(StatusCodes.OK, data, "Group governance summary fetched.").send(res);
});

export const getGroupsAnalytics = asyncHandler(async (req, res) => {
  const { range = "30d", startDate, endDate } = req.query;
  const data = await groupsService.getGroupsAnalytics({ range, startDate, endDate });
  return new ApiResponse(StatusCodes.OK, data, "Group analytics fetched.").send(res);
});

export const listGroups = asyncHandler(async (req, res) => {
  const data = await groupsService.listGroups(req.query);
  return new ApiResponse(StatusCodes.OK, data, "Groups fetched.").send(res);
});

export const exportGroupsCsv = asyncHandler(async (req, res) => {
  const filter = await groupsService.buildGroupsFilter(req.query);
  const docs = await Group.find(filter)
    .select(
      "name groupType visibility status moderationStatus securityStatus owner members lastMessageAt createdAt keyVersion",
    )
    .populate("owner", "fullName email username")
    .sort({ createdAt: -1 })
    .limit(5000)
    .lean();

  const headers = [
    "Group ID",
    "Group Name",
    "Owner",
    "Owner Email",
    "Type",
    "Visibility",
    "Status",
    "Moderation Status",
    "Security Status",
    "Members",
    "Key Version",
    "Last Activity",
    "Created At",
  ];

  const rows = docs.map((g) => [
    String(g._id),
    g.name,
    g.owner?.fullName || "",
    g.owner?.email || "",
    g.groupType || "private",
    g.visibility || "private",
    g.status || "active",
    g.moderationStatus || "clear",
    g.securityStatus || "normal",
    Array.isArray(g.members) ? g.members.length : 0,
    g.keyVersion ?? 0,
    g.lastMessageAt ? new Date(g.lastMessageAt).toISOString() : "",
    g.createdAt ? new Date(g.createdAt).toISOString() : "",
  ]);

  await recordAuditLog({
    req,
    action: "group.export",
    targetType: "group",
    targetId: "bulk",
    reason: `Exported ${rows.length} group records as CSV`,
    metadata: { count: rows.length },
  });

  const csvLines = [
    headers.map(groupsService.escapeCsvCell).join(","),
    ...rows.map((r) => r.map(groupsService.escapeCsvCell).join(",")),
  ];

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="chatty-groups-export-${new Date().toISOString().slice(0, 10)}.csv"`,
  );
  return res.status(StatusCodes.OK).send(csvLines.join("\r\n"));
});

export const getGroupDetails = asyncHandler(async (req, res) => {
  const data = await groupsService.getGroupDetails(req.params.groupId);
  return new ApiResponse(StatusCodes.OK, data, "Group details fetched.").send(res);
});

export const restrictGroup = asyncHandler(async (req, res) => {
  const data = await groupsService.restrictGroupByAdmin({
    req,
    groupId: req.params.groupId,
    payload: req.body,
  });
  return new ApiResponse(StatusCodes.OK, data, "Group restrictions updated.").send(res);
});

export const suspendGroup = asyncHandler(async (req, res) => {
  const data = await groupsService.suspendGroupByAdmin({
    req,
    groupId: req.params.groupId,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, data, "Group suspended.").send(res);
});

export const reactivateGroup = asyncHandler(async (req, res) => {
  const data = await groupsService.restoreGroupByAdmin({
    req,
    groupId: req.params.groupId,
    reason: req.body?.reason || "Group reactivated by administrator",
  });
  return new ApiResponse(StatusCodes.OK, data, "Group restored.").send(res);
});

export const archiveGroup = asyncHandler(async (req, res) => {
  const data = await groupsService.archiveGroupByAdmin({
    req,
    groupId: req.params.groupId,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, data, "Group archived.").send(res);
});

export const deleteGroupByAdmin = asyncHandler(async (req, res) => {
  const data = await groupsService.deleteGroupByAdmin({
    req,
    groupId: req.params.groupId,
    reason: req.body?.reason || "Group deleted by administrator",
    confirmName: req.body?.confirmName,
    hardDelete: Boolean(req.body?.hardDelete),
  });
  return new ApiResponse(StatusCodes.OK, data, "Group deleted.").send(res);
});

export const updateGroupConfig = asyncHandler(async (req, res) => {
  const data = await groupsService.updateGroupConfigByAdmin({
    req,
    groupId: req.params.groupId,
    payload: req.body,
  });
  return new ApiResponse(StatusCodes.OK, data, "Group configuration updated.").send(res);
});

export const removeMember = asyncHandler(async (req, res) => {
  const data = await groupsService.manageGroupMemberByAdmin({
    req,
    groupId: req.params.groupId,
    targetUserId: req.params.userId,
    action: "remove",
    reason: req.body?.reason || "Removed by administrator",
  });
  return new ApiResponse(StatusCodes.OK, data, "Member removed from group.").send(res);
});

export const suspendMember = asyncHandler(async (req, res) => {
  const data = await groupsService.manageGroupMemberByAdmin({
    req,
    groupId: req.params.groupId,
    targetUserId: req.params.userId,
    action: "suspend",
    reason: req.body?.reason || "Suspended from group by administrator",
  });
  return new ApiResponse(StatusCodes.OK, data, "Member suspended from group.").send(res);
});

export const restoreMember = asyncHandler(async (req, res) => {
  const data = await groupsService.manageGroupMemberByAdmin({
    req,
    groupId: req.params.groupId,
    targetUserId: req.params.userId,
    action: "restore",
    reason: req.body?.reason || "Group membership restored by administrator",
  });
  return new ApiResponse(StatusCodes.OK, data, "Member restored in group.").send(res);
});

export const changeMemberRole = asyncHandler(async (req, res) => {
  const data = await groupsService.manageGroupMemberByAdmin({
    req,
    groupId: req.params.groupId,
    targetUserId: req.params.userId,
    action: "role",
    role: req.body.role,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, data, "Member role updated.").send(res);
});

export const transferOwnership = asyncHandler(async (req, res) => {
  const data = await groupsService.transferGroupOwnershipByAdmin({
    req,
    groupId: req.params.groupId,
    newOwnerId: req.body.newOwnerId,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, data, "Group ownership transferred.").send(res);
});

export const bulkGroupsAction = asyncHandler(async (req, res) => {
  const data = await groupsService.bulkGroupActionByAdmin({
    req,
    groupIds: req.body.groupIds,
    action: req.body.action,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, data, "Bulk group operation completed.").send(res);
});

export const getGroupModerationWorkspace = asyncHandler(async (req, res) => {
  const data = await groupsService.listGroupModerationWorkspace(req.query);
  return new ApiResponse(StatusCodes.OK, data, "Group moderation workspace fetched.").send(res);
});

export const updateGroupModerationReport = asyncHandler(async (req, res) => {
  const data = await groupsService.updateGroupModerationReport({
    req,
    reportId: req.params.reportId,
    payload: req.body,
  });
  return new ApiResponse(StatusCodes.OK, data, "Moderation report updated.").send(res);
});

export const getGroupSecurityEvents = asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));

  const filter = {};
  if (groupId) {
    if (!isValidObjectId(groupId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
    }
    filter.$or = [
      { "details.targetId": String(groupId) },
      { "details.groupId": String(groupId) },
    ];
  } else {
    filter.type = {
      $in: [
        "group_suspended",
        "group_restored",
        "group_restricted",
        "group_ownership_transferred",
        "group_permission_changed",
        "group_deleted",
        "privilege_escalation_attempt",
      ],
    };
  }

  const [items, total] = await Promise.all([
    SecurityEvent.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", "fullName email")
      .lean(),
    SecurityEvent.countDocuments(filter),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map((e) => ({ ...e, id: String(e._id) })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Group security events fetched.",
  ).send(res);
});

export const getGroupAuditLogs = asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const { action = "" } = req.query;

  const filter = { targetType: "group" };
  if (groupId) {
    if (!isValidObjectId(groupId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
    }
    filter.targetId = String(groupId);
  }
  if (action) filter.action = action;

  const [items, total] = await Promise.all([
    AdminAuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("actorId", "fullName email role adminRole")
      .lean(),
    AdminAuditLog.countDocuments(filter),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map((l) => ({ ...l, id: String(l._id) })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Group audit history fetched.",
  ).send(res);
});
