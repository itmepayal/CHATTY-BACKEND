import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import AdminAuditLog from "./models/admin-audit-log.model.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { sanitizeIp } from "../../../shared/utils/device-info.js";
import { recordAuditLog, sanitizeAuditMetadata } from "./services/admin-audit.service.js";

const MAX_EXPORT_ROWS = 2000;

const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(25),
  action: z.string().trim().max(120).optional(),
  targetType: z.string().trim().max(80).optional(),
  status: z.enum(["success", "failure", "denied"]).optional(),
  actorId: z.string().trim().optional(),
  search: z.string().trim().max(120).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  sort: z.enum(["newest", "oldest"]).optional().default("newest"),
});

const auditExportSchema = auditQuerySchema.omit({ page: true, limit: true }).extend({
  format: z.enum(["csv", "json"]).optional().default("csv"),
  redactPii: z
    .union([z.literal("true"), z.literal("false"), z.boolean()])
    .optional()
    .transform((v) => v === true || v === "true"),
});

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
    throw new ApiError(StatusCodes.BAD_REQUEST, msg || "Invalid audit query parameters.");
  }
  return parsed.data;
}

function buildAuditFilter(q) {
  const filter = {};
  if (q.action) filter.action = q.action;
  if (q.targetType) filter.targetType = q.targetType;
  if (q.status) filter.status = q.status;

  if (q.actorId) {
    if (!isValidObjectId(q.actorId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid actorId.");
    }
    filter.actorId = q.actorId;
  }

  if (q.from || q.to) {
    const range = {};
    if (q.from) {
      const dFrom = new Date(q.from);
      if (Number.isNaN(dFrom.getTime())) {
        throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid 'from' date.");
      }
      range.$gte = dFrom;
    }
    if (q.to) {
      const dTo = new Date(q.to);
      if (Number.isNaN(dTo.getTime())) {
        throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid 'to' date.");
      }
      range.$lte = dTo;
    }
    if (range.$gte && range.$lte && range.$gte > range.$lte) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "'from' date must be earlier than 'to' date.",
      );
    }
    filter.createdAt = range;
  }

  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), "i");
    filter.$or = [
      { action: rx },
      { actorEmail: rx },
      { actorRole: rx },
      { targetType: rx },
      { targetId: rx },
      { reason: rx },
      { failureCode: rx },
    ];
  }

  return filter;
}

function formatAuditLogRow(doc) {
  return {
    ...doc,
    id: String(doc._id),
    _id: String(doc._id),
    actorId: doc.actorId ? String(doc.actorId) : null,
    metadata: sanitizeAuditMetadata(doc.metadata || {}),
    previousState: doc.previousState ? sanitizeAuditMetadata(doc.previousState) : null,
    newState: doc.newState ? sanitizeAuditMetadata(doc.newState) : null,
  };
}

export const listAuditLogs = asyncHandler(async (req, res) => {
  const q = parseValidatedQuery(auditQuerySchema, req.query);
  const filter = buildAuditFilter(q);
  const sortSpec = q.sort === "oldest" ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: -1 };

  const [items, total, distinctActions, distinctTargetTypes] = await Promise.all([
    AdminAuditLog.find(filter)
      .sort(sortSpec)
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    AdminAuditLog.countDocuments(filter),
    AdminAuditLog.distinct("action"),
    AdminAuditLog.distinct("targetType"),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: items.map(formatAuditLogRow),
      availableActions: distinctActions.filter(Boolean).sort(),
      availableTargetTypes: distinctTargetTypes.filter(Boolean).sort(),
      pagination: {
        page: q.page,
        limit: q.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.limit)),
      },
    },
    "Admin audit logs fetched.",
  ).send(res);
});

function maskEmail(email) {
  if (!email || typeof email !== "string") return "";
  const [local, domain] = email.split("@");
  if (!domain) return "[REDACTED]";
  return `${local.slice(0, 2)}***@${domain}`;
}

function escapeCsvCell(value) {
  const str = value === null || value === undefined ? "" : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export const exportAuditLogs = asyncHandler(async (req, res) => {
  const q = parseValidatedQuery(auditExportSchema, req.query);
  const filter = buildAuditFilter(q);
  const sortSpec = q.sort === "oldest" ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: -1 };

  const rawLogs = await AdminAuditLog.find(filter)
    .sort(sortSpec)
    .limit(MAX_EXPORT_ROWS)
    .lean();

  const rows = rawLogs.map((doc) => {
    const formatted = formatAuditLogRow(doc);
    if (q.redactPii) {
      formatted.actorEmail = formatted.actorEmail ? maskEmail(formatted.actorEmail) : null;
      formatted.ip = formatted.ip ? sanitizeIp(formatted.ip) : null;
    }
    return formatted;
  });

  await recordAuditLog({
    req,
    actor: req.user,
    action: "audit.exported",
    targetType: "audit",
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
      `attachment; filename="chatty-audit-logs-${stamp}.json"`,
    );
    return res.status(StatusCodes.OK).send(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          redactPii: Boolean(q.redactPii),
          count: rows.length,
          logs: rows,
        },
        null,
        2,
      ),
    );
  }

  const headers = [
    "id",
    "action",
    "targetType",
    "targetId",
    "actorEmail",
    "actorRole",
    "status",
    "failureCode",
    "reason",
    "ip",
    "createdAt",
  ];
  const csvLines = [
    headers.join(","),
    ...rows.map((r) =>
      [
        r.id,
        r.action,
        r.targetType,
        r.targetId || "",
        r.actorEmail || "",
        r.actorRole || "",
        r.status,
        r.failureCode || "",
        r.reason || "",
        r.ip || "",
        r.createdAt ? new Date(r.createdAt).toISOString() : "",
      ]
        .map(escapeCsvCell)
        .join(","),
    ),
  ];

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="chatty-audit-logs-${stamp}.csv"`,
  );
  return res.status(StatusCodes.OK).send(csvLines.join("\n"));
});
