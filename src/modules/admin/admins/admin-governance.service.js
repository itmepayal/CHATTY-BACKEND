import crypto from "crypto";
import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import AdminInvitation from "./admin-invitation.model.js";
import {
  sendAdminInvitationEmail,
  EMAIL_ERROR_CODES,
} from "../../../infrastructure/email/email-service.js";
import { getPlatformSettings } from "../settings/settings.service.js";
import { clientUrl } from "../../../shared/constants/app.constants.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissions,
} from "../rbac/permission.service.js";
import { ADMIN_ROLES } from "../rbac/roles.registry.js";
import {
  assertNotSelfPrivilegeModification,
  assertSuperAdminActor,
  runWithLastSuperAdminGuard,
  validatePermissionOverrides,
  validateRequestedRoles,
} from "../rbac/role-assignment.policy.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { recordSecurityEvent } from "../security/services/security-event.service.js";
import {
  disconnectAdminSockets,
  emitAdminEvent,
} from "../socket/admin.socket.js";
import { disconnectUser } from "../../../infrastructure/socket/socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";

const INVITE_TTL_HOURS = Number(process.env.ADMIN_INVITATION_TTL_HOURS || 48);

const SAFE_DELIVERY_MESSAGES = Object.freeze({
  [EMAIL_ERROR_CODES.NOT_CONFIGURED]:
    "Email infrastructure not configured (RESEND_API_KEY missing in server env).",
  [EMAIL_ERROR_CODES.KEY_REJECTED]:
    "Email key rejected: update RESEND_API_KEY in server env.",
  [EMAIL_ERROR_CODES.DOMAIN_NOT_VERIFIED_FOR_KEY]:
    "Sending domain not verified for this API key.",
  [EMAIL_ERROR_CODES.FROM_INVALID]:
    "Invalid sender address configured in EMAIL_FROM.",
  [EMAIL_ERROR_CODES.RATE_LIMITED]:
    "Email provider rate limit reached. Retry in a moment.",
  [EMAIL_ERROR_CODES.PROVIDER_UNAVAILABLE]:
    "Email provider temporarily unavailable. Please retry.",
});

function sanitizeDeliveryError(err) {
  const code =
    err?.code && SAFE_DELIVERY_MESSAGES[err.code]
      ? err.code
      : EMAIL_ERROR_CODES.PROVIDER_UNAVAILABLE;
  return {
    code,
    message: SAFE_DELIVERY_MESSAGES[code],
  };
}

export const hashInvitationToken = (rawToken) =>
  crypto
    .createHash("sha256")
    .update(String(rawToken || ""))
    .digest("hex");

const formatAdminSummary = (u) => {
  const adminRoles = getNormalizedUserAdminRoles(u);
  return {
    id: String(u._id),
    _id: u._id,
    fullName: u.fullName,
    email: u.email,
    username: u.username || null,
    avatar: u.avatar || null,
    role: u.role,
    adminRole: adminRoles[0] || null,
    adminRoles,
    adminPermissions: u.adminPermissions || [],
    adminPermissionDenials: u.adminPermissionDenials || [],
    effectivePermissions: resolveEffectivePermissions(u),
    status: u.status,
    twoFactorEnabled: Boolean(u.twoFactorEnabled),
    twoFactorEnrolledAt: u.twoFactorEnrolledAt || null,
    adminActivatedAt: u.adminActivatedAt || null,
    adminDeactivatedAt: u.adminDeactivatedAt || null,
    lastAdminLoginAt: u.lastAdminLoginAt || u.lastLoginAt || null,
    createdAt: u.createdAt,
  };
};

export const createInvitation = async ({
  req,
  actor,
  email,
  roles,
  permissions = [],
  sendEmailFn = sendAdminInvitationEmail,
}) => {
  assertSuperAdminActor(actor);

  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();
  const validRoles = validateRequestedRoles(roles, { allowEmpty: false });
  const { grants } = validatePermissionOverrides(permissions, []);

  if (normalizedEmail === String(actor.email || "").toLowerCase()) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "You cannot invite yourself.");
  }

  const existingAdmin = await User.findOne({
    email: normalizedEmail,
    role: "admin",
    status: "active",
  })
    .select("_id")
    .lean();
  if (existingAdmin) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "An active administrator with this email already exists.",
    );
  }

  const existingPending = await AdminInvitation.findOne({
    email: normalizedEmail,
    status: "pending",
  })
    .select("_id")
    .lean();
  if (existingPending) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "A pending invitation already exists for this email. Resend or cancel it first.",
    );
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);

  const invitation = await AdminInvitation.create({
    email: normalizedEmail,
    tokenHash,
    roles: validRoles,
    permissions: grants,
    invitedBy: actor._id || actor.id,
    status: "pending",
    deliveryStatus: "pending",
    expiresAt,
  });

  const baseUrl = clientUrl || "http://localhost:5173";
  const inviteUrl = `${String(baseUrl).replace(/\/+$/, "")}/admin/accept-invite?token=${rawToken}`;

  let emailDelivered = false;
  let deliveryError = null;
  let deliveryErrorCode = null;
  let require2FA = true;
  try {
    const settings = await getPlatformSettings();
    require2FA = settings?.requireAdmin2FA !== false;
  } catch {}

  try {
    await sendEmailFn(normalizedEmail, {
      inviteUrl,
      inviterEmail: actor.email,
      roles: validRoles,
      expiresHours: INVITE_TTL_HOURS,
      require2FA,
    });
    emailDelivered = true;
    invitation.deliveryStatus = "sent";
    invitation.deliveryErrorCode = null;
    invitation.deliveryError = null;
    invitation.deliveryAttempts = 1;
    await invitation.save();
  } catch (err) {
    const safeErr = sanitizeDeliveryError(err);
    deliveryErrorCode = safeErr.code;
    deliveryError = safeErr.message;
    invitation.deliveryStatus = "pending_delivery";
    invitation.deliveryErrorCode = deliveryErrorCode;
    invitation.deliveryError = deliveryError;
    invitation.deliveryAttempts = 1;
    await invitation.save();
  }

  await recordAuditLog({
    req,
    actor,
    action: "invitation.created",
    targetType: "admin_invitation",
    targetId: String(invitation._id),
    newState: {
      email: normalizedEmail,
      roles: validRoles,
      deliveryStatus: invitation.deliveryStatus,
      deliveryErrorCode,
      deliveryAttempts: invitation.deliveryAttempts,
    },
  });

  await recordSecurityEvent({
    req,
    actor,
    type: emailDelivered ? "admin_invitation_sent" : "admin_invitation_email_failed",
    severity: emailDelivered ? "info" : "medium",
    targetId: String(invitation._id),
    targetType: "admin_invitation",
    details: {
      invitationId: String(invitation._id),
      newRoles: validRoles,
      ...(deliveryErrorCode ? { errorCode: deliveryErrorCode } : {}),
    },
  }).catch(() => {});

  const sanitized = {
    id: String(invitation._id),
    email: invitation.email,
    roles: invitation.roles,
    permissions: invitation.permissions,
    status: invitation.status,
    deliveryStatus: invitation.deliveryStatus,
    deliveryErrorCode: invitation.deliveryErrorCode,
    deliveryError: invitation.deliveryError,
    deliveryAttempts: invitation.deliveryAttempts,
    expiresAt: invitation.expiresAt,
    createdAt: invitation.createdAt,
  };

  return {
    invitation: sanitized,
    emailSent: emailDelivered,
    deliveryErrorCode,
    operationalBlocker: emailDelivered ? null : deliveryError,
  };
};

export const listAdminInvitations = async ({
  page = 1,
  limit = 20,
  status = "",
}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  if (status) filter.status = status;

  const [items, total] = await Promise.all([
    AdminInvitation.find(filter)
      .select("-tokenHash")
      .populate("invitedBy", "fullName email")
      .populate("acceptedBy", "fullName email")
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    AdminInvitation.countDocuments(filter),
  ]);

  return {
    items: items.map((inv) => ({ ...inv, id: String(inv._id) })),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
};

export const resendInvitation = async ({
  req,
  actor,
  invitationId,
  sendEmailFn = sendAdminInvitationEmail,
}) => {
  assertSuperAdminActor(actor);
  if (!isValidObjectId(invitationId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid invitation ID.");
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);

  const invitation = await AdminInvitation.findOneAndUpdate(
    {
      _id: invitationId,
      status: { $in: ["pending", "pending_delivery", "delivery_failed"] },
    },
    {
      $set: {
        tokenHash,
        expiresAt,
        status: "pending",
        deliveryStatus: "pending_delivery",
        deliveryErrorCode: null,
        deliveryError: null,
      },
      $inc: { deliveryAttempts: 1 },
    },
    { new: true },
  );

  if (!invitation) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Pending invitation not found or already accepted/revoked.",
    );
  }

  const baseUrl = clientUrl || "http://localhost:5173";
  const inviteUrl = `${String(baseUrl).replace(/\/+$/, "")}/admin/accept-invite?token=${rawToken}`;

  let require2FA = true;
  try {
    const settings = await getPlatformSettings();
    require2FA = settings?.requireAdmin2FA !== false;
  } catch {}

  let emailSent = false;
  try {
    await sendEmailFn(invitation.email, {
      inviteUrl,
      inviterEmail: actor.email,
      roles: invitation.roles,
      expiresHours: INVITE_TTL_HOURS,
      require2FA,
    });
    invitation.deliveryStatus = "sent";
    invitation.deliveryErrorCode = null;
    invitation.deliveryError = null;
    await invitation.save();
    emailSent = true;
  } catch (err) {
    const safeErr = sanitizeDeliveryError(err);
    invitation.deliveryStatus = "pending_delivery";
    invitation.deliveryErrorCode = safeErr.code;
    invitation.deliveryError = safeErr.message;
    await invitation.save();
  }

  await recordAuditLog({
    req,
    actor,
    action: "invitation.resent",
    targetType: "admin_invitation",
    targetId: String(invitation._id),
    newState: {
      deliveryStatus: invitation.deliveryStatus,
      deliveryErrorCode: invitation.deliveryErrorCode,
      deliveryAttempts: invitation.deliveryAttempts,
      expiresAt,
    },
  });

  return {
    id: String(invitation._id),
    email: invitation.email,
    deliveryStatus: invitation.deliveryStatus,
    deliveryErrorCode: invitation.deliveryErrorCode,
    deliveryError: invitation.deliveryError,
    deliveryAttempts: invitation.deliveryAttempts,
    emailSent,
    operationalBlocker: emailSent ? null : invitation.deliveryError,
    expiresAt: invitation.expiresAt,
  };
};

export const generateFallbackInviteLink = async ({
  req,
  actor,
  invitationId,
}) => {
  assertSuperAdminActor(actor);
  if (!isValidObjectId(invitationId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid invitation ID.");
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);

  const invitation = await AdminInvitation.findOneAndUpdate(
    {
      _id: invitationId,
      status: { $in: ["pending", "pending_delivery", "delivery_failed"] },
    },
    {
      $set: {
        tokenHash,
        expiresAt,
        status: "pending",
      },
    },
    { new: true },
  );

  if (!invitation) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Pending invitation not found or already accepted/revoked.",
    );
  }

  const baseUrl = clientUrl || "http://localhost:5173";
  const inviteUrl = `${String(baseUrl).replace(/\/+$/, "")}/admin/accept-invite?token=${rawToken}`;

  await recordAuditLog({
    req,
    actor,
    action: "invitation.fallback_link_copied",
    targetType: "admin_invitation",
    targetId: String(invitation._id),
    newState: {
      email: invitation.email,
      expiresAt,
    },
  });

  return {
    id: String(invitation._id),
    email: invitation.email,
    inviteUrl,
    expiresAt: invitation.expiresAt,
  };
};

export const cancelInvitation = async ({ req, actor, invitationId }) => {
  assertSuperAdminActor(actor);
  if (!isValidObjectId(invitationId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid invitation ID.");
  }

  const inv = await AdminInvitation.findOneAndUpdate(
    { _id: invitationId, status: { $in: ["pending", "delivery_failed"] } },
    {
      $set: {
        status: "revoked",
        revokedAt: new Date(),
        revokedBy: actor._id || actor.id,
      },
    },
    { new: true },
  ).select("-tokenHash");

  if (!inv) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Pending invitation not found.");
  }

  await recordAuditLog({
    req,
    actor,
    action: "invitation.cancelled",
    targetType: "admin_invitation",
    targetId: String(inv._id),
    newState: { status: "revoked" },
  });

  return inv;
};

/**
 * Atomically consumes a valid admin invitation token and promotes matching authenticated 2FA-enabled user.
 */
export const acceptInvitation = async ({ req, userId, rawToken }) => {
  if (!rawToken || typeof rawToken !== "string") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invitation token is required.",
    );
  }

  const user = await User.findById(userId).select(
    "fullName email role adminRole adminRoles adminPermissions adminAuthorizationVersion status twoFactorEnabled",
  );
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Authenticated user not found.");
  }
  if (user.status !== "active") {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Active account required to accept invitation.",
    );
  }
  if (!user.twoFactorEnabled) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "You must enable two-factor authentication (2FA) before accepting administrative privileges.",
    );
  }

  const tokenHash = hashInvitationToken(rawToken.trim());
  const now = new Date();

  let session = null;
  let useTx = false;
  try {
    session = await mongoose.startSession();
    session.startTransaction();
    useTx = true;
  } catch {
    session = null;
    useTx = false;
  }

  const runAccept = async (txSession) => {
    const opts = txSession ? { session: txSession } : {};

    // First verify invitation matches email before consuming or check atomically with email filter!
    const consumed = await AdminInvitation.findOneAndUpdate(
      {
        tokenHash,
        email: String(user.email).toLowerCase(),
        status: "pending",
        expiresAt: { $gt: now },
      },
      {
        $set: {
          status: "accepted",
          acceptedAt: now,
          acceptedBy: user._id,
        },
      },
      { new: true, ...opts },
    );

    if (!consumed) {
      // Distinguish expired / wrong email / invalid without leaking secrets
      const existing = await AdminInvitation.findOne({ tokenHash })
        .select("email status expiresAt")
        .lean();
      if (!existing) {
        throw new ApiError(
          StatusCodes.NOT_FOUND,
          "Invalid or already used invitation token.",
        );
      }
      if (existing.email !== String(user.email).toLowerCase()) {
        throw new ApiError(
          StatusCodes.FORBIDDEN,
          "Invitation email does not match your authenticated account.",
        );
      }
      if (existing.status !== "pending") {
        throw new ApiError(
          StatusCodes.CONFLICT,
          `Invitation is no longer active (${existing.status}).`,
        );
      }
      throw new ApiError(StatusCodes.GONE, "Invitation token has expired.");
    }

    const updatedUser = await User.findByIdAndUpdate(
      user._id,
      {
        $set: {
          role: "admin",
          adminRoles: consumed.roles,
          adminRole: consumed.roles[0] || null,
          adminPermissions: consumed.permissions || [],
          adminPermissionDenials: [],
          adminActivatedAt: now,
          adminActivatedBy: consumed.invitedBy,
        },
        $inc: { adminAuthorizationVersion: 1 },
      },
      { new: true, runValidators: true, ...opts },
    );

    await Session.updateMany(
      { userId: user._id, revoked: false },
      {
        $set: {
          adminAuthorizationVersion: updatedUser.adminAuthorizationVersion,
        },
      },
      opts,
    );

    return { consumed, updatedUser };
  };

  let result;
  try {
    result = await runAccept(useTx ? session : null);
    if (useTx) await session.commitTransaction();
  } catch (err) {
    if (useTx && session) await session.abortTransaction().catch(() => {});
    if (
      useTx &&
      (err?.code === 20 ||
        err?.message?.includes("replica set member") ||
        err?.errorResponse?.code === 20)
    ) {
      result = await runAccept(null);
    } else {
      throw err;
    }
  } finally {
    if (session) session.endSession().catch(() => {});
  }

  await recordAuditLog({
    req,
    actor: result.updatedUser,
    action: "invitation.accepted",
    targetType: "admin_invitation",
    targetId: String(result.consumed._id),
    newState: {
      adminRoles: result.updatedUser.adminRoles,
      adminPermissions: result.updatedUser.adminPermissions,
    },
  });

  await recordSecurityEvent({
    req,
    actor: result.updatedUser,
    type: "admin_invitation_accepted",
    severity: "info",
    targetId: String(result.consumed._id),
    targetType: "admin_invitation",
    details: {
      invitationId: String(result.consumed._id),
      adminRoles: result.updatedUser.adminRoles,
    },
  }).catch(() => {});

  emitAdminEvent("admin:security", "admin:role:updated", {
    adminId: String(result.updatedUser._id),
    adminRoles: result.updatedUser.adminRoles,
  });

  return formatAdminSummary(result.updatedUser);
};

export const listAdmins = async ({
  page = 1,
  limit = 20,
  search = "",
  role = "",
  status = "",
}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));

  const filter = {
    $or: [
      { role: "admin" },
      { role: { $in: ADMIN_ROLES } },
      { "adminRoles.0": { $exists: true } },
      { adminRole: { $ne: null } },
    ],
  };
  if (status) filter.status = status;
  if (role) {
    filter.$and = filter.$and || [];
    filter.$and.push({ $or: [{ adminRoles: role }, { adminRole: role }] });
  }
  if (search && String(search).trim()) {
    const escaped = String(search)
      .trim()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(escaped, "i");
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [{ fullName: rx }, { email: rx }, { username: rx }],
    });
  }

  const [rows, total] = await Promise.all([
    User.find(filter)
      .select(
        "fullName email username avatar role adminRole adminRoles adminPermissions adminPermissionDenials status twoFactorEnabled twoFactorEnrolledAt adminActivatedAt adminDeactivatedAt lastLoginAt lastAdminLoginAt createdAt",
      )
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    User.countDocuments(filter),
  ]);

  return {
    items: rows.map(formatAdminSummary),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
};

export const getAdminDetails = async (adminId) => {
  if (!isValidObjectId(adminId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid administrator ID.");
  }

  const admin = await User.findById(adminId)
    .select(
      "fullName email username avatar role adminRole adminRoles adminPermissions adminPermissionDenials adminAuthorizationVersion status twoFactorEnabled twoFactorEnrolledAt adminActivatedAt adminActivatedBy adminDeactivatedAt adminDeactivatedBy lastLoginAt lastAdminLoginAt createdAt",
    )
    .populate("adminActivatedBy", "fullName email")
    .populate("adminDeactivatedBy", "fullName email")
    .lean();

  if (
    !admin ||
    (!isAdminAccount(admin) && !admin.adminRoles?.length && !admin.adminRole)
  ) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Administrator not found.");
  }

  const [sessions, auditLogs] = await Promise.all([
    Session.find({ userId: admin._id })
      .select(
        "device ip lastActivity expiresAt revoked createdAt mfaVerifiedAt",
      )
      .sort({ lastActivity: -1 })
      .limit(20)
      .lean(),
    AdminAuditLog.find({
      $or: [{ targetId: String(admin._id) }, { actorId: admin._id }],
    })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean(),
  ]);

  return {
    admin: formatAdminSummary(admin),
    sessions,
    auditLogs,
  };
};

export const updateAdminRoles = async ({
  req,
  actor,
  adminId,
  adminRoles,
  reason = "RBAC role update",
}) => {
  assertSuperAdminActor(actor);
  if (!isValidObjectId(adminId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid administrator ID.");
  }
  assertNotSelfPrivilegeModification(actor, adminId);

  const requestedRoles = validateRequestedRoles(adminRoles, {
    allowEmpty: true,
  });

  const updated = await runWithLastSuperAdminGuard({
    actorId: actor._id || actor.id,
    targetUserId: adminId,
    willRemoveSuperAdmin: !requestedRoles.includes("super_admin"),
    operationFn: async (txSession) => {
      const opts = txSession ? { session: txSession } : {};
      const target = await User.findById(adminId, null, opts);
      if (!target) {
        throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
      }

      const previousState = {
        role: target.role,
        adminRoles: getNormalizedUserAdminRoles(target),
        adminRole: target.adminRole,
      };

      if (requestedRoles.length === 0) {
        target.role = "user";
        target.adminRoles = [];
        target.adminRole = null;
        target.adminPermissions = [];
        target.adminPermissionDenials = [];
        target.adminDeactivatedAt = new Date();
        target.adminDeactivatedBy = actor._id || actor.id;
      } else {
        target.role = "admin";
        target.adminRoles = requestedRoles;
        target.adminRole = requestedRoles[0];
        if (!target.adminActivatedAt) {
          target.adminActivatedAt = new Date();
          target.adminActivatedBy = actor._id || actor.id;
        }
      }

      target.adminAuthorizationVersion =
        (target.adminAuthorizationVersion || 0) + 1;
      target.tokenVersion = (target.tokenVersion || 0) + 1;

      await target.save(opts);

      await Session.updateMany(
        { userId: target._id, revoked: false },
        { $set: { revoked: true } },
        opts,
      );

      return { target, previousState };
    },
  });

  await disconnectAdminSockets(updated.target._id);
  await disconnectUser(updated.target._id);

  await recordAuditLog({
    req,
    actor,
    action: requestedRoles.length === 0 ? "role.revoked" : "role.assigned",
    targetType: "user",
    targetId: String(updated.target._id),
    reason,
    previousState: updated.previousState,
    newState: {
      role: updated.target.role,
      adminRoles: updated.target.adminRoles,
    },
  });

  await recordSecurityEvent({
    req,
    actor,
    type: "role_assignment_changed",
    severity: "medium",
    targetId: String(updated.target._id),
    targetType: "user",
    details: {
      previousRoles: updated.previousState?.adminRoles || [],
      newRoles: updated.target.adminRoles || [],
      reason,
    },
  }).catch(() => {});

  emitAdminEvent("admin:security", "admin:role:updated", {
    adminId: String(updated.target._id),
    adminRoles: updated.target.adminRoles,
  });

  return formatAdminSummary(updated.target);
};

export const updateAdminPermissions = async ({
  req,
  actor,
  adminId,
  adminPermissions = [],
  adminPermissionDenials = [],
  reason = "Permission overrides update",
}) => {
  assertSuperAdminActor(actor);
  if (!isValidObjectId(adminId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid administrator ID.");
  }
  assertNotSelfPrivilegeModification(actor, adminId);

  const { grants, denials } = validatePermissionOverrides(
    adminPermissions,
    adminPermissionDenials,
  );

  const target = await User.findById(adminId);
  if (!target || !isAdminAccount(target)) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Administrator not found.");
  }

  const previousState = {
    adminPermissions: target.adminPermissions || [],
    adminPermissionDenials: target.adminPermissionDenials || [],
  };

  target.adminPermissions = grants;
  target.adminPermissionDenials = denials;
  target.adminAuthorizationVersion =
    (target.adminAuthorizationVersion || 0) + 1;
  await target.save();

  await Session.updateMany(
    { userId: target._id, revoked: false },
    { $set: { revoked: true, revokedAt: new Date() } },
  );
  await disconnectAdminSockets(target._id);

  await recordAuditLog({
    req,
    actor,
    action: "permission.updated",
    targetType: "user",
    targetId: String(target._id),
    reason,
    previousState,
    newState: { adminPermissions: grants, adminPermissionDenials: denials },
  });

  await recordSecurityEvent({
    req,
    actor,
    type: "permission_assignment_changed",
    severity: "medium",
    targetId: String(target._id),
    targetType: "user",
    details: {
      previousPermissions: previousState.adminPermissions,
      newPermissions: grants,
      reason,
    },
  }).catch(() => {});

  return formatAdminSummary(target);
};

export const updateAdminAccountStatus = async ({
  req,
  actor,
  adminId,
  status,
  reason = "Admin lifecycle update",
}) => {
  assertSuperAdminActor(actor);
  if (!isValidObjectId(adminId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid administrator ID.");
  }
  assertNotSelfPrivilegeModification(actor, adminId);

  if (!["active", "suspended", "deactivated"].includes(status)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invalid admin status transition.",
    );
  }

  const res = await runWithLastSuperAdminGuard({
    actorId: actor._id || actor.id,
    targetUserId: adminId,
    willRemoveSuperAdmin: status !== "active",
    operationFn: async (txSession) => {
      const opts = txSession ? { session: txSession } : {};
      const target = await User.findById(adminId, null, opts);
      if (!target || !isAdminAccount(target)) {
        throw new ApiError(StatusCodes.NOT_FOUND, "Administrator not found.");
      }

      const previousState = { status: target.status };
      target.status = status;
      target.statusReason = reason;
      target.statusUpdatedAt = new Date();
      target.statusUpdatedBy = actor._id || actor.id;
      target.adminAuthorizationVersion =
        (target.adminAuthorizationVersion || 0) + 1;

      if (status === "active") {
        target.adminActivatedAt = new Date();
        target.adminActivatedBy = actor._id || actor.id;
      } else {
        target.adminDeactivatedAt = new Date();
        target.adminDeactivatedBy = actor._id || actor.id;
        target.tokenVersion = (target.tokenVersion || 0) + 1;
      }

      await target.save(opts);

      if (status !== "active") {
        await Session.updateMany(
          { userId: target._id, revoked: false },
          { $set: { revoked: true } },
          opts,
        );
      }

      return { target, previousState };
    },
  });

  if (status !== "active") {
    await disconnectAdminSockets(res.target._id);
    await disconnectUser(res.target._id);
  }

  await recordAuditLog({
    req,
    actor,
    action: `admin.status_${status}`,
    targetType: "user",
    targetId: String(res.target._id),
    reason,
    previousState: res.previousState,
    newState: { status },
  });

  if (status !== "active") {
    await recordSecurityEvent({
      req,
      actor,
      type: "admin_account_locked",
      severity: "high",
      targetId: String(res.target._id),
      targetType: "user",
      details: {
        previousValue: res.previousState?.status,
        newValue: status,
        reason,
      },
    }).catch(() => {});
  }

  return formatAdminSummary(res.target);
};

export const revokeTargetAdminSessions = async ({
  req,
  actor,
  adminId,
  reason = "Administrative sessions revoked",
}) => {
  assertSuperAdminActor(actor);
  if (!isValidObjectId(adminId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid administrator ID.");
  }

  const target = await User.findById(adminId);
  if (!target || !isAdminAccount(target)) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Administrator not found.");
  }

  target.adminAuthorizationVersion =
    (target.adminAuthorizationVersion || 0) + 1;
  target.tokenVersion = (target.tokenVersion || 0) + 1;
  await target.save();

  const updated = await Session.updateMany(
    { userId: target._id, revoked: false },
    { $set: { revoked: true } },
  );
  await disconnectAdminSockets(target._id);
  await disconnectUser(target._id);

  await recordAuditLog({
    req,
    actor,
    action: "admin.sessions_revoked",
    targetType: "user",
    targetId: String(target._id),
    reason,
    metadata: { revokedCount: updated.modifiedCount },
  });

  return { adminId: String(target._id), revokedCount: updated.modifiedCount };
};
