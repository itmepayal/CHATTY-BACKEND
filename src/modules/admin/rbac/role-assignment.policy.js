import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import { ADMIN_ROLES, EXCLUSIVE_ADMIN_ROLES } from "./roles.registry.js";
import { isRegisteredPermission } from "./permissions.registry.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
} from "./permission.service.js";

// In-process async mutex queue to serialize concurrent Super Admin transitions
// on standalone MongoDB instances where multi-document transactions are unavailable.
let superAdminLockPromise = Promise.resolve();

/**
 * Executes an async critical section under an atomic mutex + optional MongoDB transaction
 * to protect the "at least one active Super Admin remains" invariant.
 * Verifies remaining active Super Admins BEFORE committing / mutating on standalone DBs too.
 */
export const runWithLastSuperAdminGuard = async ({
  actorId = null,
  targetUserId,
  willRemoveSuperAdmin = true,
  operationFn,
}) => {
  let release;
  const nextLock = new Promise((resolve) => {
    release = resolve;
  });
  const previousLock = superAdminLockPromise;
  superAdminLockPromise = nextLock;

  await previousLock;

  let session = null;
  let useTx = false;
  try {
    try {
      session = await mongoose.startSession();
      session.startTransaction();
      useTx = true;
    } catch {
      session = null;
      useTx = false;
    }

    const verifyInvariant = async (txSession) => {
      const opts = txSession ? { session: txSession } : {};
      if (actorId) {
        const freshActor = await User.findById(actorId, null, opts)
          .select("role status adminRole adminRoles")
          .lean();
        const actorRoles = getNormalizedUserAdminRoles(freshActor);
        if (
          !freshActor ||
          !isAdminAccount(freshActor) ||
          freshActor.status !== "active" ||
          !actorRoles.includes("super_admin")
        ) {
          throw new ApiError(
            StatusCodes.UNAUTHORIZED,
            "Actor administrative privileges were revoked concurrently.",
          );
        }
      }

      if (willRemoveSuperAdmin) {
        const otherSuperAdmins = await User.countDocuments(
          {
            _id: { $ne: targetUserId },
            status: "active",
            $or: [
              { role: "admin", adminRoles: "super_admin" },
              { role: "admin", adminRole: "super_admin" },
              { role: "super_admin" },
            ],
          },
          opts,
        );
        if (otherSuperAdmins < 1) {
          throw new ApiError(
            StatusCodes.CONFLICT,
            "Cannot remove, demote, or deactivate the last active Super Admin.",
          );
        }
      }
    };

    try {
      await verifyInvariant(useTx ? session : null);
      const result = await operationFn(useTx ? session : null);

      const postCountQuery = User.countDocuments({
        status: "active",
        $or: [
          { role: "admin", adminRoles: "super_admin" },
          { role: "admin", adminRole: "super_admin" },
          { role: "super_admin" },
        ],
      });
      if (useTx) postCountQuery.session(session);
      const remaining = await postCountQuery;
      if (remaining < 1) {
        throw new ApiError(
          StatusCodes.CONFLICT,
          "Cannot remove, demote, or deactivate the last active Super Admin.",
        );
      }

      if (useTx) {
        await session.commitTransaction();
      }
      return result;
    } catch (err) {
      if (useTx && session) {
        await session.abortTransaction().catch(() => {});
      }
      if (
        useTx &&
        (err?.code === 20 ||
          err?.message?.includes("replica set member") ||
          err?.errorResponse?.code === 20)
      ) {
        await verifyInvariant(null);
        return await operationFn(null);
      }
      throw err;
    } finally {
      if (session) {
        session.endSession().catch(() => {});
      }
    }
  } finally {
    release();
  }
};

/**
 * Validates that only an active Super Admin may manage admin roles/permissions/lifecycle.
 */
export const assertSuperAdminActor = (actorUser) => {
  const actorRoles = getNormalizedUserAdminRoles(actorUser);
  if (
    !actorUser ||
    !isAdminAccount(actorUser) ||
    actorUser.status !== "active" ||
    !actorRoles.includes("super_admin")
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only an active Super Admin may perform privileged role or admin lifecycle changes.",
    );
  }
};

/**
 * Validates that targetId !== actorId for privileged self-modification defense.
 */
export const assertNotSelfPrivilegeModification = (actorUser, targetUserId) => {
  const actorId = String(actorUser?._id || actorUser?.id || "");
  if (actorId && actorId === String(targetUserId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Administrators cannot modify their own privileged roles, permissions, or status.",
    );
  }
};

/**
 * Validates requested multi-role array against canonical registry and Super Admin exclusivity.
 */
export const validateRequestedRoles = (rolesInput, { allowEmpty = false } = {}) => {
  if (!Array.isArray(rolesInput)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "adminRoles must be an array.");
  }

  const deduped = Array.from(new Set(rolesInput));
  if (!allowEmpty && deduped.length === 0) {
    throw new ApiError(
      StatusCodes.UNPROCESSABLE_ENTITY,
      "An administrator must hold at least one valid administrative role.",
    );
  }

  for (const r of deduped) {
    if (!ADMIN_ROLES.includes(r)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Unknown administrative role: ${String(r)}.`,
      );
    }
    if (EXCLUSIVE_ADMIN_ROLES.has(r) && deduped.length > 1) {
      throw new ApiError(
        StatusCodes.UNPROCESSABLE_ENTITY,
        "The super_admin role is exclusive and cannot be combined with other roles.",
      );
    }
  }

  return deduped;
};

/**
 * Validates explicit grants & denials arrays strictly against registered permissions.
 */
export const validatePermissionOverrides = (grants = [], denials = []) => {
  if (!Array.isArray(grants) || !Array.isArray(denials)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Permission grants and denials must be arrays.",
    );
  }

  const cleanGrants = Array.from(new Set(grants));
  const cleanDenials = Array.from(new Set(denials));

  for (const g of cleanGrants) {
    if (!isRegisteredPermission(g)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Unregistered permission grant rejected: ${String(g)}.`,
      );
    }
  }
  for (const d of cleanDenials) {
    if (!isRegisteredPermission(d)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Unregistered permission denial rejected: ${String(d)}.`,
      );
    }
  }

  return { grants: cleanGrants, denials: cleanDenials };
};
