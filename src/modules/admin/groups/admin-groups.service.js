import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import Group from "../../groups/models/group.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import GroupKey from "../../groups/models/group-key.model.js";
import GroupInvite from "../../groups/models/group-invite.model.js";
import GroupArchive from "../../groups/models/group-archive.model.js";
import User from "../../users/models/users.model.js";
import Report from "../../messaging/models/report.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import SecurityEvent from "../security/models/security-event.model.js";
import { terminateGroupCallByGroup } from "../../calling/signaling/groupCallSignaling.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { recordSecurityEvent } from "../security/services/security-event.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { deleteFileToCloudinary } from "../../../config/cloudinary.config.js";

const escapeRegex = (val) =>
  String(val || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
export const escapeCsvCell = (value) => {
  let str = value === null || value === undefined ? "" : String(value);
  if (CSV_FORMULA_PREFIX_RE.test(str)) str = `'${str}`;
  return `"${str.replace(/"/g, '""')}"`;
};

const pctDelta = (current, previous) => {
  if (!previous) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
};

const parseRangeWindow = ({ range = "30d", startDate, endDate } = {}) => {
  const now = new Date();
  let start = new Date(now.getTime() - 30 * 86400_000);
  let end = now;

  if (startDate) {
    const parsed = new Date(startDate);
    if (!Number.isNaN(parsed.getTime())) start = parsed;
  } else if (range === "24h") {
    start = new Date(now.getTime() - 86400_000);
  } else if (range === "7d") {
    start = new Date(now.getTime() - 7 * 86400_000);
  } else if (range === "30d") {
    start = new Date(now.getTime() - 30 * 86400_000);
  } else if (range === "90d") {
    start = new Date(now.getTime() - 90 * 86400_000);
  }

  if (endDate) {
    const parsedEnd = new Date(endDate);
    if (!Number.isNaN(parsedEnd.getTime())) end = parsedEnd;
  }

  const spanMs = Math.max(3600_000, end.getTime() - start.getTime());
  const prevEnd = new Date(start.getTime());
  const prevStart = new Date(start.getTime() - spanMs);
  return { range, start, end, prevStart, prevEnd };
};

export const getGroupsSummary = async ({ range = "30d", startDate, endDate } = {}) => {
  const { start, end, prevStart, prevEnd } = parseRangeWindow({ range, startDate, endDate });
  const now = new Date();
  const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const startOfYesterday = new Date(startOfToday.getTime() - 86400_000);

  const nonDeleted = { status: { $ne: "deleted" } };

  const [
    totalGroups,
    activeGroups,
    suspendedGroups,
    restrictedGroups,
    archivedGroups,
    flaggedGroups,
    pendingGroupModeration,
    pendingGroupReports,
    memberAgg,
    totalGroupMessages,
    groupsCreatedToday,
    groupsCreatedYesterday,
    createdInRange,
    createdPrevRange,
    suspendedInRange,
    suspendedPrevRange,
    messagesInRange,
    messagesPrevRange,
  ] = await Promise.all([
    Group.countDocuments(nonDeleted),
    Group.countDocuments({ status: "active" }),
    Group.countDocuments({ status: "suspended" }),
    Group.countDocuments({ status: "restricted" }),
    Group.countDocuments({ status: "archived" }),
    Group.countDocuments({
      ...nonDeleted,
      $or: [
        { moderationStatus: { $in: ["pending", "under_review", "action_required"] } },
        { securityStatus: { $in: ["elevated", "critical"] } },
      ],
    }),
    Group.countDocuments({
      ...nonDeleted,
      moderationStatus: { $in: ["pending", "under_review", "action_required"] },
    }),
    Report.countDocuments({
      targetType: "group",
      status: { $in: ["pending", "under_review"] },
    }),
    Group.aggregate([
      { $match: nonDeleted },
      { $project: { count: { $size: { $ifNull: ["$members", []] } } } },
      { $group: { _id: null, total: { $sum: "$count" } } },
    ]),
    GroupMessage.countDocuments({}),
    Group.countDocuments({ ...nonDeleted, createdAt: { $gte: startOfToday } }),
    Group.countDocuments({
      ...nonDeleted,
      createdAt: { $gte: startOfYesterday, $lt: startOfToday },
    }),
    Group.countDocuments({ ...nonDeleted, createdAt: { $gte: start, $lte: end } }),
    Group.countDocuments({ ...nonDeleted, createdAt: { $gte: prevStart, $lt: prevEnd } }),
    Group.countDocuments({ status: "suspended", suspendedAt: { $gte: start, $lte: end } }),
    Group.countDocuments({ status: "suspended", suspendedAt: { $gte: prevStart, $lt: prevEnd } }),
    GroupMessage.countDocuments({ createdAt: { $gte: start, $lte: end } }),
    GroupMessage.countDocuments({ createdAt: { $gte: prevStart, $lt: prevEnd } }),
  ]);

  const totalGroupMembers = memberAgg[0]?.total || 0;

  return {
    totalGroups,
    activeGroups,
    suspendedGroups,
    restrictedGroups,
    archivedGroups,
    pendingModeration: pendingGroupModeration + pendingGroupReports,
    totalGroupMembers,
    totalGroupMessages,
    groupsCreatedToday,
    flaggedGroups,
    deltas: {
      totalGroupsPct: pctDelta(createdInRange, createdPrevRange),
      suspendedGroupsPct: pctDelta(suspendedInRange, suspendedPrevRange),
      groupsCreatedTodayPct: pctDelta(groupsCreatedToday, groupsCreatedYesterday),
      totalGroupMessagesPct: pctDelta(messagesInRange, messagesPrevRange),
    },
    range,
    generatedAt: now.toISOString(),
  };
};

export const buildGroupsFilter = async ({
  search = "",
  status = "",
  groupType = "",
  moderationStatus = "",
  minMembers,
  maxMembers,
  createdFrom = "",
  createdTo = "",
  activity = "",
} = {}) => {
  const filter = {};

  if (status) {
    filter.status = status;
  } else {
    filter.status = { $ne: "deleted" };
  }

  if (groupType && ["public", "private"].includes(groupType)) {
    filter.groupType = groupType;
  }
  if (
    moderationStatus &&
    ["clear", "pending", "under_review", "action_required", "resolved", "dismissed"].includes(
      moderationStatus,
    )
  ) {
    filter.moderationStatus = moderationStatus;
  }

  if (createdFrom || createdTo) {
    filter.createdAt = {};
    if (createdFrom) {
      const d = new Date(createdFrom);
      if (!Number.isNaN(d.getTime())) filter.createdAt.$gte = d;
    }
    if (createdTo) {
      const d = new Date(createdTo);
      if (!Number.isNaN(d.getTime())) filter.createdAt.$lte = d;
    }
    if (Object.keys(filter.createdAt).length === 0) delete filter.createdAt;
  }

  const now = new Date();
  if (activity === "active_24h") {
    filter.lastMessageAt = { $gte: new Date(now.getTime() - 86400_000) };
  } else if (activity === "active_7d") {
    filter.lastMessageAt = { $gte: new Date(now.getTime() - 7 * 86400_000) };
  } else if (activity === "inactive_30d") {
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [
        { lastMessageAt: { $lt: new Date(now.getTime() - 30 * 86400_000) } },
        { lastMessageAt: null },
      ],
    });
  }

  const exprParts = [];
  if (minMembers !== undefined && minMembers !== "" && Number.isFinite(Number(minMembers))) {
    exprParts.push({ $gte: [{ $size: { $ifNull: ["$members", []] } }, Number(minMembers)] });
  }
  if (maxMembers !== undefined && maxMembers !== "" && Number.isFinite(Number(maxMembers))) {
    exprParts.push({ $lte: [{ $size: { $ifNull: ["$members", []] } }, Number(maxMembers)] });
  }
  if (exprParts.length === 1) {
    filter.$expr = exprParts[0];
  } else if (exprParts.length > 1) {
    filter.$expr = { $and: exprParts };
  }

  if (search && String(search).trim()) {
    const q = String(search).trim();
    const rx = new RegExp(escapeRegex(q), "i");
    const owners = await User.find({
      $or: [{ fullName: rx }, { username: rx }, { email: rx }],
    })
      .select("_id")
      .limit(100)
      .lean();
    const orList = [{ name: rx }];
    if (isValidObjectId(q)) {
      orList.push({ _id: new mongoose.Types.ObjectId(q) });
    }
    if (owners.length > 0) {
      orList.push({ owner: { $in: owners.map((u) => u._id) } });
    }
    filter.$and = filter.$and || [];
    filter.$and.push({ $or: orList });
  }

  return filter;
};

export const listGroups = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const sortBy = ["createdAt", "lastMessageAt", "name", "status"].includes(query.sortBy)
    ? query.sortBy
    : "createdAt";
  const sortDir = query.sortOrder === "asc" ? 1 : -1;

  const filter = await buildGroupsFilter(query);

  const [groups, total] = await Promise.all([
    Group.find(filter)
      .select(
        "name description avatar owner members groupType visibility lastMessageAt status suspendedReason suspendedAt moderationStatus securityStatus restrictions permissions keyVersion keyRotationPending createdAt updatedAt",
      )
      .populate("owner", "fullName email username avatar status")
      .sort({ [sortBy]: sortDir, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Group.countDocuments(filter),
  ]);

  const groupIds = groups.map((g) => g._id);
  const [messageCounts, reportCounts] = groupIds.length
    ? await Promise.all([
        GroupMessage.aggregate([
          { $match: { groupId: { $in: groupIds } } },
          { $group: { _id: "$groupId", count: { $sum: 1 } } },
        ]),
        Report.aggregate([
          {
            $match: {
              groupId: { $in: groupIds },
              status: { $in: ["pending", "under_review"] },
            },
          },
          { $group: { _id: "$groupId", count: { $sum: 1 } } },
        ]),
      ])
    : [[], []];

  const countMap = new Map(messageCounts.map((m) => [String(m._id), m.count]));
  const reportMap = new Map(reportCounts.map((r) => [String(r._id), r.count]));

  const items = groups.map((g) => ({
    id: String(g._id),
    _id: g._id,
    name: g.name,
    description: g.description || "",
    avatar: g.avatar || null,
    owner: g.owner,
    groupType: g.groupType || "private",
    visibility: g.visibility || "private",
    memberCount: Array.isArray(g.members) ? g.members.length : 0,
    messageCount: countMap.get(String(g._id)) || 0,
    pendingReportsCount: reportMap.get(String(g._id)) || 0,
    status: g.status || "active",
    moderationStatus: g.moderationStatus || "clear",
    securityStatus: g.securityStatus || "normal",
    restrictions: g.restrictions || {},
    permissions: g.permissions || {},
    suspendedReason: g.suspendedReason || null,
    suspendedAt: g.suspendedAt || null,
    keyVersion: g.keyVersion ?? 0,
    lastMessageAt: g.lastMessageAt || null,
    createdAt: g.createdAt,
  }));

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const getGroupDetails = async (groupId) => {
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }

  const group = await Group.findById(groupId)
    .populate("owner", "fullName email username avatar status")
    .populate("members.userId", "fullName email username avatar status")
    .populate("suspendedBy restoredBy archivedBy", "fullName email")
    .lean();

  if (!group) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");
  }

  const oid = new mongoose.Types.ObjectId(groupId);
  const since14d = new Date(Date.now() - 14 * 86400_000);

  const [
    messageCount,
    encryptedMessageCount,
    activeInvitesCount,
    pendingReportsCount,
    messagesPerDayAgg,
    recentReports,
    recentSecurityEvents,
    recentAuditLogs,
  ] = await Promise.all([
    GroupMessage.countDocuments({ groupId: oid }),
    GroupMessage.countDocuments({ groupId: oid, $or: [{ e2ee: true }, { isEncrypted: true }] }),
    GroupInvite.countDocuments({ groupId: oid, status: "pending" }),
    Report.countDocuments({ groupId: oid, status: { $in: ["pending", "under_review"] } }),
    GroupMessage.aggregate([
      { $match: { groupId: oid, createdAt: { $gte: since14d } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Report.find({ groupId: oid })
      .sort({ createdAt: -1 })
      .limit(20)
      .populate("reporterId assignedTo resolvedBy", "fullName email")
      .lean(),
    SecurityEvent.find({
      $or: [{ "details.targetId": String(groupId) }, { "details.groupId": String(groupId) }],
    })
      .sort({ createdAt: -1 })
      .limit(25)
      .lean(),
    AdminAuditLog.find({ targetType: "group", targetId: String(groupId) })
      .sort({ createdAt: -1 })
      .limit(30)
      .populate("actorId", "fullName email")
      .lean(),
  ]);

  const joinMap = new Map();
  for (const m of group.members || []) {
    if (!m.joinedAt) continue;
    const d = new Date(m.joinedAt);
    if (Number.isNaN(d.getTime()) || d < since14d) continue;
    const key = d.toISOString().slice(0, 10);
    joinMap.set(key, (joinMap.get(key) || 0) + 1);
  }
  const membersJoinedPerDay = Array.from(joinMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, count]) => ({ date, count }));

  const suspendedSet = new Set(
    (group.suspendedMembers || []).map((s) => String(s.userId)),
  );
  const members = (group.members || []).map((m) => {
    const uid = String(m.userId?._id || m.userId);
    return {
      ...m,
      userId: m.userId,
      isOwner: uid === String(group.owner?._id || group.owner),
      isGroupSuspended: suspendedSet.has(uid),
    };
  });

  // Strictly E2EE zero-knowledge — never returns GroupMessage.text or GroupKey.wrappedKey
  return {
    group: {
      ...group,
      id: String(group._id),
      status: group.status || "active",
      groupType: group.groupType || "private",
      visibility: group.visibility || "private",
      moderationStatus: group.moderationStatus || "clear",
      securityStatus: group.securityStatus || "normal",
      members,
      memberCount: members.length,
    },
    metrics: {
      messageCount,
      encryptedMessageCount,
      activeInvitesCount,
      pendingReportsCount,
      adminCount: members.filter((m) => m.role === "admin").length,
      suspendedMemberCount: suspendedSet.size,
    },
    activity: {
      messagesPerDay: messagesPerDayAgg.map((r) => ({ date: r._id, count: r.count })),
      membersJoinedPerDay,
      lastMessageAt: group.lastMessageAt || null,
    },
    recentReports,
    recentSecurityEvents,
    recentAuditLogs,
    e2eeNotice:
      "Message contents and wrapped group encryption keys are zero-knowledge and never exposed.",
  };
};

export const getGroupsAnalytics = async ({ range = "30d", startDate, endDate } = {}) => {
  const { start, end } = parseRangeWindow({ range, startDate, endDate });
  const fmt = range === "24h" ? "%Y-%m-%dT%H:00" : "%Y-%m-%d";

  const [
    creationTrends,
    activeGroupsOverTime,
    membershipGrowth,
    messagesPerDay,
    mostActiveGroups,
    typeDistribution,
    suspensionTrends,
    moderationTrends,
  ] = await Promise.all([
    Group.aggregate([
      { $match: { status: { $ne: "deleted" }, createdAt: { $gte: start, $lte: end } } },
      { $group: { _id: { $dateToString: { format: fmt, date: "$createdAt" } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    GroupMessage.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      {
        $group: {
          _id: {
            bucket: { $dateToString: { format: fmt, date: "$createdAt" } },
            groupId: "$groupId",
          },
        },
      },
      { $group: { _id: "$_id.bucket", count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    Group.aggregate([
      { $match: { status: { $ne: "deleted" } } },
      { $unwind: "$members" },
      { $match: { "members.joinedAt": { $gte: start, $lte: end } } },
      {
        $group: {
          _id: { $dateToString: { format: fmt, date: "$members.joinedAt" } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    GroupMessage.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      { $group: { _id: { $dateToString: { format: fmt, date: "$createdAt" } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    GroupMessage.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      { $group: { _id: "$groupId", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 8 },
      {
        $lookup: {
          from: "groups",
          localField: "_id",
          foreignField: "_id",
          as: "group",
        },
      },
      { $unwind: { path: "$group", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          groupId: "$_id",
          name: { $ifNull: ["$group.name", "Deleted Group"] },
          count: 1,
        },
      },
    ]),
    Group.aggregate([
      { $match: { status: { $ne: "deleted" } } },
      { $group: { _id: { $ifNull: ["$groupType", "private"] }, count: { $sum: 1 } } },
    ]),
    AdminAuditLog.aggregate([
      {
        $match: {
          targetType: "group",
          action: "group.suspend",
          createdAt: { $gte: start, $lte: end },
        },
      },
      { $group: { _id: { $dateToString: { format: fmt, date: "$createdAt" } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    Report.aggregate([
      { $match: { targetType: "group", createdAt: { $gte: start, $lte: end } } },
      { $group: { _id: { $dateToString: { format: fmt, date: "$createdAt" } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
  ]);

  const toPoints = (rows) => rows.map((r) => ({ label: r._id, value: r.count }));

  return {
    range,
    creationTrends: toPoints(creationTrends),
    activeGroupsOverTime: toPoints(activeGroupsOverTime),
    membershipGrowth: toPoints(membershipGrowth),
    messagesPerDay: toPoints(messagesPerDay),
    mostActiveGroups: mostActiveGroups.map((g) => ({
      groupId: String(g.groupId),
      label: g.name,
      value: g.count,
    })),
    typeDistribution: Object.fromEntries(typeDistribution.map((t) => [t._id, t.count])),
    suspensionTrends: toPoints(suspensionTrends),
    moderationTrends: toPoints(moderationTrends),
  };
};

export const restrictGroupByAdmin = async ({ req, groupId, payload }) => {
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");

  const prevState = { status: group.status, restrictions: { ...(group.restrictions || {}) } };
  const actorId = req.user._id || req.user.id;

  group.restrictions = {
    disableInvites: Boolean(payload.disableInvites),
    disableMemberAdd: Boolean(payload.disableMemberAdd),
    restrictMetadataEdit: Boolean(payload.restrictMetadataEdit),
    restrictRoleChanges: Boolean(payload.restrictRoleChanges),
    restrictMessaging: Boolean(payload.restrictMessaging),
    reason: payload.reason,
    appliedAt: new Date(),
    appliedBy: actorId,
  };
  const anyRestricted =
    group.restrictions.disableInvites ||
    group.restrictions.disableMemberAdd ||
    group.restrictions.restrictMetadataEdit ||
    group.restrictions.restrictRoleChanges ||
    group.restrictions.restrictMessaging;

  if (group.status === "active" && anyRestricted) {
    group.status = "restricted";
  } else if (group.status === "restricted" && !anyRestricted) {
    group.status = "active";
  }
  group.securityStatus = anyRestricted ? "elevated" : group.securityStatus;
  await group.save();

  await Promise.all([
    recordAuditLog({
      req,
      action: "group.restrict",
      targetType: "group",
      targetId: String(groupId),
      reason: payload.reason,
      metadata: { previousState: prevState, newState: { status: group.status, restrictions: group.restrictions } },
    }),
    recordSecurityEvent({
      req,
      actor: req.user,
      type: "group_restricted",
      severity: "medium",
      targetId: String(groupId),
      targetType: "group",
      details: { groupId: String(groupId), reason: payload.reason },
    }),
  ]);

  emitAdminEvent("admin:moderation", "admin:group:status", {
    groupId: String(groupId),
    status: group.status,
  });
  emitAdminEvent("admin:moderation", "admin:group:updated", {
    groupId: String(groupId),
    status: group.status,
  });

  return { id: String(groupId), status: group.status, restrictions: group.restrictions };
};

export const suspendGroupByAdmin = async ({ req, groupId, reason }) => {
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");

  const previousStatus = group.status;
  group.status = "suspended";
  group.suspendedReason = reason;
  group.suspendedAt = new Date();
  group.suspendedBy = req.user._id || req.user.id;
  await group.save();

  terminateGroupCallByGroup(io, groupId, "group-suspended");

  await Promise.all([
    recordAuditLog({
      req,
      action: "group.suspend",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { groupName: group.name, previousStatus, newStatus: "suspended" },
    }),
    recordSecurityEvent({
      req,
      actor: req.user,
      type: "group_suspended",
      severity: "high",
      targetId: String(groupId),
      targetType: "group",
      details: { groupId: String(groupId), reason },
    }),
  ]);

  emitAdminEvent("admin:moderation", "admin:group:status", {
    groupId: String(groupId),
    status: "suspended",
  });
  emitAdminEvent("admin:moderation", "admin:group:suspended", {
    groupId: String(groupId),
    status: "suspended",
    reason,
  });

  return { id: String(groupId), status: "suspended", suspendedReason: group.suspendedReason };
};

export const restoreGroupByAdmin = async ({ req, groupId, reason = "Group restored by administrator" }) => {
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");
  if (group.status === "deleted") {
    throw new ApiError(StatusCodes.CONFLICT, "Deleted groups cannot be restored without recovery.");
  }

  const previousStatus = group.status;
  group.status = "active";
  group.suspendedReason = null;
  group.suspendedAt = null;
  group.suspendedBy = null;
  group.archivedAt = null;
  group.archivedBy = null;
  group.restoredAt = new Date();
  group.restoredBy = req.user._id || req.user.id;
  group.restorationReason = reason;
  group.restrictions = {
    disableInvites: false,
    disableMemberAdd: false,
    restrictMetadataEdit: false,
    restrictRoleChanges: false,
    restrictMessaging: false,
    reason: null,
    appliedAt: null,
    appliedBy: null,
  };
  await group.save();

  await Promise.all([
    recordAuditLog({
      req,
      action: "group.restore",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { groupName: group.name, previousStatus, newStatus: "active" },
    }),
    recordSecurityEvent({
      req,
      actor: req.user,
      type: "group_restored",
      severity: "info",
      targetId: String(groupId),
      targetType: "group",
      details: { groupId: String(groupId), reason },
    }),
  ]);

  emitAdminEvent("admin:moderation", "admin:group:status", {
    groupId: String(groupId),
    status: "active",
  });
  emitAdminEvent("admin:moderation", "admin:group:restored", {
    groupId: String(groupId),
    status: "active",
    previousStatus,
  });

  return { id: String(groupId), previousStatus, status: "active" };
};

export const archiveGroupByAdmin = async ({ req, groupId, reason }) => {
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");

  const previousStatus = group.status;
  group.status = "archived";
  group.archivedAt = new Date();
  group.archivedBy = req.user._id || req.user.id;
  await group.save();

  terminateGroupCallByGroup(io, groupId, "group-archived-by-admin");

  await recordAuditLog({
    req,
    action: "group.archive",
    targetType: "group",
    targetId: String(groupId),
    reason,
    metadata: { groupName: group.name, previousStatus, newStatus: "archived" },
  });

  emitAdminEvent("admin:moderation", "admin:group:status", {
    groupId: String(groupId),
    status: "archived",
  });
  emitAdminEvent("admin:moderation", "admin:group:archived", {
    groupId: String(groupId),
    status: "archived",
  });

  return { id: String(groupId), status: "archived" };
};

export const deleteGroupByAdmin = async ({ req, groupId, reason, confirmName, hardDelete = false }) => {
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");

  if (confirmName && confirmName.trim() !== group.name) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Group name confirmation does not match.");
  }

  const groupName = group.name;
  const previousStatus = group.status;
  terminateGroupCallByGroup(io, groupId, "group-deleted-by-admin");

  if (hardDelete) {
    const avatarPublicId = group.avatar?.public_id;
    await Promise.all([
      GroupMessage.deleteMany({ groupId }),
      GroupKey.deleteMany({ groupId }),
      GroupInvite.deleteMany({ groupId }),
      GroupArchive.deleteMany({ groupId }),
      Group.findByIdAndDelete(groupId),
    ]);
    if (avatarPublicId) {
      await deleteFileToCloudinary(avatarPublicId, "image").catch(() => {});
    }
  } else {
    group.status = "deleted";
    group.deletedAt = new Date();
    group.deletedBy = req.user._id || req.user.id;
    group.deletionReason = reason;
    await group.save();
  }

  await Promise.all([
    recordAuditLog({
      req,
      action: "group.delete",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { groupName, previousStatus, hardDelete: Boolean(hardDelete) },
    }),
    recordSecurityEvent({
      req,
      actor: req.user,
      type: "group_deleted",
      severity: "high",
      targetId: String(groupId),
      targetType: "group",
      details: { groupId: String(groupId), reason },
    }),
  ]);

  emitAdminEvent("admin:moderation", "admin:group:deleted", {
    groupId: String(groupId),
  });

  return { deletedGroupId: String(groupId), softDeleted: !hardDelete };
};

export const updateGroupConfigByAdmin = async ({ req, groupId, payload }) => {
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");

  const prev = {
    name: group.name,
    description: group.description,
    groupType: group.groupType,
    visibility: group.visibility,
    whoCanPin: group.whoCanPin,
    mentionAllPermission: group.mentionAllPermission,
    permissions: { ...(group.permissions || {}) },
  };

  if (payload.name !== undefined) group.name = payload.name;
  if (payload.description !== undefined) group.description = payload.description;
  if (payload.groupType !== undefined) group.groupType = payload.groupType;
  if (payload.visibility !== undefined) group.visibility = payload.visibility;
  if (payload.whoCanPin !== undefined) group.whoCanPin = payload.whoCanPin;
  if (payload.mentionAllPermission !== undefined) {
    group.mentionAllPermission = payload.mentionAllPermission;
  }
  if (payload.permissions && typeof payload.permissions === "object") {
    group.permissions = {
      ...(group.permissions || {}),
      ...payload.permissions,
    };
  }

  await group.save();

  await Promise.all([
    recordAuditLog({
      req,
      action: "group.config_update",
      targetType: "group",
      targetId: String(groupId),
      reason: payload.reason || "Group configuration updated by administrator",
      metadata: { previousState: prev },
    }),
    recordSecurityEvent({
      req,
      actor: req.user,
      type: "group_permission_changed",
      severity: "medium",
      targetId: String(groupId),
      targetType: "group",
      details: { groupId: String(groupId), reason: payload.reason || "Config update" },
    }),
  ]);

  emitAdminEvent("admin:moderation", "admin:group:updated", {
    groupId: String(groupId),
  });

  return { group: group.toObject() };
};

export const manageGroupMemberByAdmin = async ({ req, groupId, targetUserId, action, role, reason }) => {
  if (!isValidObjectId(groupId) || !isValidObjectId(targetUserId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group or user ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");

  const tId = String(targetUserId);
  const isOwner = String(group.owner) === tId;
  const member = group.members.find((m) => String(m.userId) === tId);
  if (!member) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User is not a member of this group.");
  }

  if (action === "remove") {
    if (isOwner) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Cannot remove the group owner. Transfer ownership first.",
      );
    }
    group.members = group.members.filter((m) => String(m.userId) !== tId);
    group.suspendedMembers = (group.suspendedMembers || []).filter(
      (m) => String(m.userId) !== tId,
    );
    group.keyRotationPending = true;
    await group.save();
    await recordAuditLog({
      req,
      action: "group.member_remove",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { targetUserId: tId },
    });
    emitAdminEvent("admin:moderation", "admin:group:member-removed", {
      groupId: String(groupId),
      userId: tId,
    });
    return { removed: true, userId: tId };
  }

  if (action === "suspend") {
    if (isOwner) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Cannot suspend the group owner.");
    }
    const already = (group.suspendedMembers || []).some((m) => String(m.userId) === tId);
    if (!already) {
      group.suspendedMembers.push({
        userId: targetUserId,
        reason,
        suspendedAt: new Date(),
        suspendedBy: req.user._id || req.user.id,
      });
      await group.save();
    }
    await recordAuditLog({
      req,
      action: "group.member_suspend",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { targetUserId: tId },
    });
    emitAdminEvent("admin:moderation", "admin:group:updated", { groupId: String(groupId) });
    return { suspended: true, userId: tId };
  }

  if (action === "restore") {
    group.suspendedMembers = (group.suspendedMembers || []).filter(
      (m) => String(m.userId) !== tId,
    );
    await group.save();
    await recordAuditLog({
      req,
      action: "group.member_restore",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { targetUserId: tId },
    });
    emitAdminEvent("admin:moderation", "admin:group:updated", { groupId: String(groupId) });
    return { restored: true, userId: tId };
  }

  if (action === "role") {
    if (isOwner) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Owner role cannot be downgraded directly.");
    }
    const previousRole = member.role;
    member.role = role;
    await group.save();
    await recordAuditLog({
      req,
      action: "group.member_role_change",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { targetUserId: tId, previousRole, newRole: role },
    });
    emitAdminEvent("admin:moderation", "admin:group:updated", { groupId: String(groupId) });
    return { userId: tId, role };
  }

  throw new ApiError(StatusCodes.BAD_REQUEST, "Unsupported member action.");
};

export const transferGroupOwnershipByAdmin = async ({ req, groupId, newOwnerId, reason }) => {
  if (!isValidObjectId(groupId) || !isValidObjectId(newOwnerId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group or user ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");

  const newId = String(newOwnerId);
  const member = group.members.find((m) => String(m.userId) === newId);
  if (!member) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "New owner must already be an active member of the group.",
    );
  }
  const isSuspended = (group.suspendedMembers || []).some((s) => String(s.userId) === newId);
  if (isSuspended) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Cannot transfer ownership to a group-suspended member.",
    );
  }

  const previousOwnerId = String(group.owner);
  group.owner = member.userId;
  member.role = "admin";
  await group.save();

  await Promise.all([
    recordAuditLog({
      req,
      action: "group.ownership_transfer",
      targetType: "group",
      targetId: String(groupId),
      reason,
      metadata: { previousOwnerId, newOwnerId: newId },
    }),
    recordSecurityEvent({
      req,
      actor: req.user,
      type: "group_ownership_transferred",
      severity: "high",
      targetId: String(groupId),
      targetType: "group",
      details: { groupId: String(groupId), reason },
    }),
  ]);

  emitAdminEvent("admin:moderation", "admin:group:updated", {
    groupId: String(groupId),
    newOwnerId: newId,
  });

  return { groupId: String(groupId), previousOwnerId, newOwnerId: newId };
};

export const bulkGroupActionByAdmin = async ({ req, groupIds, action, reason }) => {
  const uniqueIds = [...new Set((groupIds || []).map(String))].slice(0, 50);
  const succeeded = [];
  const failed = [];

  for (const gid of uniqueIds) {
    try {
      if (action === "suspend") {
        await suspendGroupByAdmin({ req, groupId: gid, reason });
      } else if (action === "restore") {
        await restoreGroupByAdmin({ req, groupId: gid, reason });
      } else if (action === "archive") {
        await archiveGroupByAdmin({ req, groupId: gid, reason });
      }
      succeeded.push(gid);
    } catch (err) {
      failed.push({ groupId: gid, error: err?.message || "Failed" });
    }
  }

  return { action, total: uniqueIds.length, succeeded, failed };
};

export const listGroupModerationWorkspace = async ({ page = 1, limit = 20, status = "" } = {}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const reportFilter = { targetType: "group" };
  if (status) reportFilter.status = status;

  const [reports, totalReports, flaggedGroups] = await Promise.all([
    Report.find(reportFilter)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .populate("groupId", "name status moderationStatus securityStatus memberCount")
      .populate("reporterId assignedTo resolvedBy", "fullName email")
      .lean(),
    Report.countDocuments(reportFilter),
    Group.find({
      status: { $ne: "deleted" },
      $or: [
        { moderationStatus: { $in: ["pending", "under_review", "action_required"] } },
        { securityStatus: { $in: ["elevated", "critical"] } },
      ],
    })
      .select("name status moderationStatus securityStatus owner members updatedAt")
      .populate("owner", "fullName email")
      .sort({ updatedAt: -1 })
      .limit(30)
      .lean(),
  ]);

  return {
    reports: reports.map((r) => ({ ...r, id: String(r._id) })),
    flaggedGroups: flaggedGroups.map((g) => ({
      ...g,
      id: String(g._id),
      memberCount: g.members?.length || 0,
    })),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total: totalReports,
      totalPages: Math.max(1, Math.ceil(totalReports / safeLimit)),
    },
  };
};

export const updateGroupModerationReport = async ({ req, reportId, payload }) => {
  if (!isValidObjectId(reportId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid report ID.");
  }
  const report = await Report.findById(reportId);
  if (!report) throw new ApiError(StatusCodes.NOT_FOUND, "Report not found.");

  if (payload.status) report.status = payload.status;
  if (payload.assignedTo !== undefined) {
    report.assignedTo = payload.assignedTo && isValidObjectId(payload.assignedTo)
      ? payload.assignedTo
      : null;
  }
  if (payload.resolutionNote !== undefined) report.resolutionNote = payload.resolutionNote;
  if (payload.actionTaken !== undefined) report.actionTaken = payload.actionTaken;
  if (["reviewed", "dismissed", "action_taken"].includes(report.status)) {
    report.resolvedBy = req.user._id || req.user.id;
    report.resolvedAt = new Date();
  }
  await report.save();

  if (report.groupId) {
    const modStatus =
      report.status === "dismissed"
        ? "dismissed"
        : report.status === "action_taken" || report.status === "reviewed"
          ? "resolved"
          : report.status === "under_review"
            ? "under_review"
            : "pending";
    await Group.updateOne({ _id: report.groupId }, { $set: { moderationStatus: modStatus } });
  }

  await recordAuditLog({
    req,
    action: "group.moderation_update",
    targetType: "group",
    targetId: String(report.groupId || report._id),
    reason: payload.resolutionNote || `Report updated to ${report.status}`,
    metadata: { reportId: String(report._id), status: report.status, actionTaken: report.actionTaken },
  });

  emitAdminEvent("admin:moderation", "admin:group:moderation-updated", {
    reportId: String(report._id),
    groupId: report.groupId ? String(report.groupId) : null,
    status: report.status,
  });

  return report.toObject();
};
