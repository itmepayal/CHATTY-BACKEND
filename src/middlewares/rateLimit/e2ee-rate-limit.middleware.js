import {
  createRateLimiter,
  defaultIpKeyGenerator,
  defaultUserKeyGenerator,
} from "./rate-limit.factory.js";
import { RATE_LIMIT_CONFIG } from "../../shared/constants/rate-limit.constants.js";

export const e2eeRegisterLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_REGISTER.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_REGISTER.max,
  message: RATE_LIMIT_CONFIG.E2EE_REGISTER.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const e2eeBackupLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_BACKUP.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_BACKUP.max,
  message: RATE_LIMIT_CONFIG.E2EE_BACKUP.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const e2eeResetLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_RESET.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_RESET.max,
  message: RATE_LIMIT_CONFIG.E2EE_RESET.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const e2eePublicKeysLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_PUBLIC_KEYS.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_PUBLIC_KEYS.max,
  message: RATE_LIMIT_CONFIG.E2EE_PUBLIC_KEYS.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const e2eeDeviceRotateLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_DEVICE_ROTATE.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_DEVICE_ROTATE.max,
  message: RATE_LIMIT_CONFIG.E2EE_DEVICE_ROTATE.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const e2eeLinkRequestLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_LINK_REQUEST.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_LINK_REQUEST.max,
  message: RATE_LIMIT_CONFIG.E2EE_LINK_REQUEST.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const deviceLinkRequestIpLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.DEVICE_LINK_REQUEST_IP.windowMs,
  max: RATE_LIMIT_CONFIG.DEVICE_LINK_REQUEST_IP.max,
  message: RATE_LIMIT_CONFIG.DEVICE_LINK_REQUEST_IP.message,
  keyGenerator: defaultIpKeyGenerator,
});

export const e2eeLinkPinLookupLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_LINK_PIN_LOOKUP.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_LINK_PIN_LOOKUP.max,
  message: RATE_LIMIT_CONFIG.E2EE_LINK_PIN_LOOKUP.message,
  keyGenerator: (req) => {
    const uid = req.user?._id ?? req.user?.id ?? "anon";
    return `${String(uid)}:${defaultIpKeyGenerator(req)}`;
  },
});

export const e2eeLinkApproveLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_LINK_APPROVE.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_LINK_APPROVE.max,
  message: RATE_LIMIT_CONFIG.E2EE_LINK_APPROVE.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const e2eeKeyPackagesLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_KEY_PACKAGES.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_KEY_PACKAGES.max,
  message: RATE_LIMIT_CONFIG.E2EE_KEY_PACKAGES.message,
  keyGenerator: defaultUserKeyGenerator,
});

export const e2eeMlsRelayLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_CONFIG.E2EE_MLS_RELAY.windowMs,
  max: RATE_LIMIT_CONFIG.E2EE_MLS_RELAY.max,
  message: RATE_LIMIT_CONFIG.E2EE_MLS_RELAY.message,
  keyGenerator: defaultUserKeyGenerator,
});
