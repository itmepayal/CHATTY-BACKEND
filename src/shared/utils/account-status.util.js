import { StatusCodes } from "http-status-codes";
import ApiError from "../errors/api-error.js";
import { AUTH_MESSAGES } from "../../modules/auth/constants/auth.constants.js";

/**
 * Returns the localized forbidden message for a non-active user status.
 */
export const getAccountStatusErrorMessage = (status) => {
  if (status === "banned") {
    return AUTH_MESSAGES.ACCOUNT_BANNED || "Your account has been banned. Please contact support.";
  }
  if (status === "deactivated") {
    return AUTH_MESSAGES.ACCOUNT_DEACTIVATED || "Your account has been deactivated. Please contact support.";
  }
  return AUTH_MESSAGES.ACCOUNT_SUSPENDED;
};

/**
 * Throws 403 Forbidden if user account is suspended, banned, or deactivated.
 */
export const assertActiveAccount = (user) => {
  if (user && user.status && user.status !== "active") {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      getAccountStatusErrorMessage(user.status),
    );
  }
};
