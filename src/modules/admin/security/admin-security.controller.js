import SecurityEvent from "./models/security-event.model.js";
import Session from "../../auth/models/session.model.js";
import User from "../../users/models/users.model.js";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";

export const getSecurityOverview = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const { type = "", severity = "" } = req.query;
  const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const filter = {};
  if (type) filter.type = type;
  if (severity) filter.severity = severity;

  const [
    events,
    total,
    events24h,
    highSeverity24h,
    adminsWithout2fa,
    totalAdmins,
    revokedSessions24h,
  ] = await Promise.all([
    SecurityEvent.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    SecurityEvent.countDocuments(filter),
    SecurityEvent.countDocuments({ createdAt: { $gte: last24h } }),
    SecurityEvent.countDocuments({
      createdAt: { $gte: last24h },
      severity: { $in: ["high", "critical"] },
    }),
    User.countDocuments({
      $or: [{ role: "admin" }, { adminRole: { $ne: null } }],
      twoFactorEnabled: { $ne: true },
    }),
    User.countDocuments({
      $or: [{ role: "admin" }, { adminRole: { $ne: null } }],
    }),
    Session.countDocuments({ revoked: true, updatedAt: { $gte: last24h } }),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      summary: {
        events24h,
        highSeverity24h,
        totalAdmins,
        adminsWithout2fa,
        revokedSessions24h,
        mandatoryAdmin2faEnv: process.env.ADMIN_REQUIRE_2FA === "true",
      },
      items: events.map((e) => ({ ...e, id: String(e._id) })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Security overview fetched.",
  ).send(res);
});
