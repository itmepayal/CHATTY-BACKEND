import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import SecurityEvent from "./models/security-event.model.js";
import Session from "../../auth/models/session.model.js";
import User from "../../users/models/users.model.js";
import AdminInvitation from "../admins/admin-invitation.model.js";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import { ADMIN_ROLES } from "../rbac/roles.registry.js";
import { getPlatformSettings } from "../settings/settings.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { normalizeIp, sanitizeIp } from "../../../shared/utils/device-info.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import {
  getSecurityEventDefinition,
  SECURITY_CATEGORIES,
  SECURITY_EVENT_TYPES,
  SECURITY_SEVERITIES,
} from "./security-event.registry.js";
import { sanitizeSecurityMetadata } from "./services/security-event.service.js";

const MAX_EXPORT_ROWS = 2000;

const summaryQuerySchema = z.object({
  period: z.enum(["24h", "7d"]).optional().default("24h"),
});

const eventsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(25),
  severity: z.enum(SECURITY_SEVERITIES).optional(),
  type: z.enum(SECURITY_EVENT_TYPES).optional(),
  category: z.enum(SECURITY_CATEGORIES).optional(),
  actor: z.string().trim().max(120).optional(),
  ip: z.string().trim().max(45).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  search: z.string().trim().max(120).optional(),
  sort: z
    .enum(["newest", "oldest", "severity", "occurrences"])
    .optional()
    .default("newest"),
});

const exportQuerySchema = eventsQuerySchema.omit({ page: true, limit: true }).extend({
  format: z.enum(["csv", "json"]).optional().default("csv"),
  redactPii: z
    .union([z.literal("true"), z.literal("false"), z.boolean()])
    .optional()
    .transform((v) => v === true || v === "true"),
});

function parsePeriodWindow(period = "24h") {
  const now = new Date();
  const ms = period === "7d" ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  return { now, since: new Date(now.getTime() - ms) };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseValidatedQuery(schema, rawQuery) {
  const cleanRaw = Object.fromEntries(
    Object.entries(rawQuery || {}).filter(([, v]) => v !== "" && v !== undefined),
  );
  const parsed = schema.safeParse(cleanRaw);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join("; ");
    throw new ApiError(StatusCodes.BAD_REQUEST, msg || "Invalid query parameters.");
  }
  return parsed.data;
}

function buildEventsFilter(q) {
  const filter = {};
  if (q.severity) filter.severity = q.severity;
  if (q.type) filter.type = q.type;
  if (q.category) filter.category = q.category;

  if (q.ip) {
    const normalized = normalizeIp(q.ip);
    if (normalized) filter.ip = normalized;
  }

  if (q.actor) {
    if (isValidObjectId(q.actor)) {
      filter.userId = q.actor;
    } else {
      filter.email = new RegExp(escapeRegex(q.actor), "i");
    }
  }

  if (q.from || q.to) {
    const range = {};
    if (q.from) {
      const dFrom = new Date(q.from);
      if (Number.isNaN(dFrom.getTime())) {
        throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid 'from' ISO date.");
      }
      range.$gte = dFrom;
    }
    if (q.to) {
      const dTo = new Date(q.to);
      if (Number.isNaN(dTo.getTime())) {
        throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid 'to' ISO date.");
      }
      range.$lte = dTo;
    }
    if (range.$gte && range.$lte && range.$gte > range.$lte) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "'from' date must be earlier than 'to' date.",
      );
    }
    filter.lastSeen = range;
  }

  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), "i");
    filter.$or = [
      { email: rx },
      { label: rx },
      { path: rx },
      { ip: rx },
      { "details.reason": rx },
    ];
  }

  return filter;
}

function getSortSpec(sort) {
  switch (sort) {
    case "oldest":
      return { lastSeen: 1, createdAt: 1 };
    case "occurrences":
      return { count: -1, lastSeen: -1 };
    case "severity":
      return { severity: -1, lastSeen: -1 };
    case "newest":
    default:
      return { lastSeen: -1, createdAt: -1 };
  }
}

function formatSecurityEventRow(doc) {
  const def = getSecurityEventDefinition(doc.type);
  return {
    id: String(doc._id),
    _id: String(doc._id),
    type: doc.type,
    label: doc.label || def.label,
    category: doc.category || def.category,
    description: def.description,
    severity: doc.severity || def.defaultSeverity,
    actorType: doc.actorType || (doc.userId ? "user" : "anonymous"),
    userId: doc.userId ? String(doc.userId) : null,
    email: doc.email || null,
    ip: doc.ip || null,
    userAgentSummary: doc.userAgentSummary || null,
    path: doc.path || null,
    method: doc.method || null,
    targetId: doc.targetId || null,
    targetType: doc.targetType || null,
    count: doc.count ?? 1,
    firstSeen: doc.firstSeen || doc.createdAt,
    lastSeen: doc.lastSeen || doc.createdAt,
    details: sanitizeSecurityMetadata(doc.details || {}),
    createdAt: doc.createdAt,
  };
}

async function computeSecuritySummary(period = "24h") {
  const { now, since } = parsePeriodWindow(period);
  const timeMatch = {
    $or: [
      { lastSeen: { $gte: since } },
      { lastSeen: { $exists: false }, createdAt: { $gte: since } },
    ],
  };

  const activeAdminFilter = {
    status: "active",
    $or: [
      { role: "admin" },
      { role: { $in: ADMIN_ROLES } },
      { "adminRoles.0": { $exists: true } },
      { adminRole: { $ne: null } },
    ],
  };

  const [
    securityEvents,
    highCriticalEvents,
    totalActiveAdmins,
    adminsWithout2fa,
    pendingInvitationsCount,
    revokedSessions,
    settings,
    severityAgg,
    categoryAgg,
  ] = await Promise.all([
    SecurityEvent.countDocuments(timeMatch),
    SecurityEvent.countDocuments({
      ...timeMatch,
      severity: { $in: ["high", "critical"] },
    }),
    User.countDocuments(activeAdminFilter),
    User.countDocuments({
      ...activeAdminFilter,
      twoFactorEnabled: { $ne: true },
    }),
    AdminInvitation.countDocuments({
      status: { $in: ["pending", "pending_delivery"] },
      expiresAt: { $gt: now },
    }),
    Session.countDocuments({
      revoked: true,
      $or: [
        { revokedAt: { $gte: since } },
        { revokedAt: null, updatedAt: { $gte: since } },
      ],
    }),
    getPlatformSettings({ fresh: true, failClosedSecurity: true }),
    SecurityEvent.aggregate([
      { $match: timeMatch },
      { $group: { _id: "$severity", count: { $sum: 1 } } },
    ]),
    SecurityEvent.aggregate([
      { $match: timeMatch },
      { $group: { _id: "$category", count: { $sum: 1 } } },
    ]),
  ]);

  const enrolledCount = Math.max(0, totalActiveAdmins - adminsWithout2fa);
  const severityBreakdown = Object.fromEntries(
    SECURITY_SEVERITIES.map((s) => [s, 0]),
  );
  for (const row of severityAgg) {
    if (row._id && row._id in severityBreakdown) {
      severityBreakdown[row._id] = row.count;
    }
  }

  const categoryBreakdown = Object.fromEntries(
    SECURITY_CATEGORIES.map((c) => [c, 0]),
  );
  for (const row of categoryAgg) {
    if (row._id && row._id in categoryBreakdown) {
      categoryBreakdown[row._id] = row.count;
    }
  }

  return {
    period,
    generatedAt: now.toISOString(),
    securityEvents,
    highCriticalEvents,
    adminTwoFactor: {
      totalActiveAdmins,
      enrolledCount,
      without2faCount: adminsWithout2fa,
      pendingInvitationsCount,
    },
    revokedSessions,
    requireAdmin2FA: Boolean(settings?.requireAdmin2FA !== false),
    severityBreakdown,
    categoryBreakdown,
  };
}

export const getSecuritySummary = asyncHandler(async (req, res) => {
  const { period } = parseValidatedQuery(summaryQuerySchema, req.query);
  const summary = await computeSecuritySummary(period);
  return new ApiResponse(
    StatusCodes.OK,
    summary,
    "Security summary fetched.",
  ).send(res);
});

export const listSecurityEvents = asyncHandler(async (req, res) => {
  const q = parseValidatedQuery(eventsQuerySchema, req.query);
  const filter = buildEventsFilter(q);
  const sortSpec = getSortSpec(q.sort);

  const [events, total] = await Promise.all([
    SecurityEvent.find(filter)
      .sort(sortSpec)
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    SecurityEvent.countDocuments(filter),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: events.map(formatSecurityEventRow),
      pagination: {
        page: q.page,
        limit: q.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.limit)),
      },
    },
    "Security events fetched.",
  ).send(res);
});

export const getSecurityOverview = asyncHandler(async (req, res) => {
  const q = parseValidatedQuery(eventsQuerySchema, req.query);
  const filter = buildEventsFilter(q);
  const sortSpec = getSortSpec(q.sort);

  const [summary, events, total] = await Promise.all([
    computeSecuritySummary("24h"),
    SecurityEvent.find(filter)
      .sort(sortSpec)
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    SecurityEvent.countDocuments(filter),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      summary: {
        ...summary,
        // Legacy aliases preserved for backward compatibility
        events24h: summary.securityEvents,
        highSeverity24h: summary.highCriticalEvents,
        totalAdmins: summary.adminTwoFactor.totalActiveAdmins,
        adminsWithout2fa: summary.adminTwoFactor.without2faCount,
        revokedSessions24h: summary.revokedSessions,
      },
      items: events.map(formatSecurityEventRow),
      pagination: {
        page: q.page,
        limit: q.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.limit)),
      },
    },
    "Security overview fetched.",
  ).send(res);
});

function maskEmail(email) {
  if (!email || typeof email !== "string") return "";
  const [local, domain] = email.split("@");
  if (!domain) return "[REDACTED]";
  const prefix = local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

function escapeCsvCell(value) {
  const str = value === null || value === undefined ? "" : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export const exportSecurityEvents = asyncHandler(async (req, res) => {
  const q = parseValidatedQuery(exportQuerySchema, req.query);
  const filter = buildEventsFilter(q);
  const sortSpec = getSortSpec(q.sort);

  const rawEvents = await SecurityEvent.find(filter)
    .sort(sortSpec)
    .limit(MAX_EXPORT_ROWS)
    .lean();

  const rows = rawEvents.map((doc) => {
    const formatted = formatSecurityEventRow(doc);
    if (q.redactPii) {
      formatted.email = formatted.email ? maskEmail(formatted.email) : null;
      formatted.ip = formatted.ip ? sanitizeIp(formatted.ip) : null;
    }
    return formatted;
  });

  await recordAuditLog({
    req,
    actor: req.user,
    action: "security.events.exported",
    targetType: "security",
    targetId: "export",
    metadata: {
      format: q.format,
      recordCount: rows.length,
      redactPii: Boolean(q.redactPii),
    },
  });

  const stamp = new Date().toISOString().slice(0, 10);

  if (q.format === "json") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="chatty-security-events-${stamp}.json"`,
    );
    return res.status(StatusCodes.OK).send(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          redactPii: Boolean(q.redactPii),
          count: rows.length,
          events: rows,
        },
        null,
        2,
      ),
    );
  }

  const headers = [
    "id",
    "type",
    "label",
    "category",
    "severity",
    "actorType",
    "email",
    "ip",
    "path",
    "method",
    "count",
    "firstSeen",
    "lastSeen",
    "reason",
  ];
  const csvLines = [
    headers.join(","),
    ...rows.map((r) =>
      [
        r.id,
        r.type,
        r.label,
        r.category,
        r.severity,
        r.actorType,
        r.email || "",
        r.ip || "",
        r.path || "",
        r.method || "",
        r.count,
        r.firstSeen ? new Date(r.firstSeen).toISOString() : "",
        r.lastSeen ? new Date(r.lastSeen).toISOString() : "",
        r.details?.reason || "",
      ]
        .map(escapeCsvCell)
        .join(","),
    ),
  ];

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="chatty-security-events-${stamp}.csv"`,
  );
  return res.status(StatusCodes.OK).send(csvLines.join("\n"));
});
