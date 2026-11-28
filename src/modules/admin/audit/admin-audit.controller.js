import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import AdminAuditLog from "./models/admin-audit-log.model.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";

export const listAuditLogs = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const { action = "", targetType = "", actorId = "", search = "", from = "", to = "" } = req.query;

  const filter = {};
  if (action) filter.action = action;
  if (targetType) filter.targetType = targetType;
  if (actorId && isValidObjectId(actorId)) filter.actorId = actorId;
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }
  if (search && String(search).trim()) {
    const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(escaped, "i");
    filter.$or = [{ action: rx }, { actorEmail: rx }, { targetId: rx }, { reason: rx }];
  }

  const [items, total, distinctActions] = await Promise.all([
    AdminAuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AdminAuditLog.countDocuments(filter),
    AdminAuditLog.distinct("action"),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map((l) => ({ ...l, id: String(l._id) })),
      availableActions: distinctActions.sort(),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Admin audit logs fetched.",
  ).send(res);
});
