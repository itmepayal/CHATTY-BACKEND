export const PERMISSIONS = Object.freeze({
  DASHBOARD_READ: "dashboard.read",

  USERS_READ: "users.read",
  USERS_UPDATE: "users.update",
  USERS_SUSPEND: "users.suspend",
  USERS_BAN: "users.ban",
  USERS_DEACTIVATE: "users.deactivate",
  USERS_DELETE: "users.delete",

  SESSIONS_READ: "sessions.read",
  SESSIONS_REVOKE: "sessions.revoke",

  GROUPS_READ: "groups.read",
  GROUPS_MODERATE: "groups.moderate",
  GROUPS_DELETE: "groups.delete",

  REPORTS_READ: "reports.read",
  REPORTS_ASSIGN: "reports.assign",
  REPORTS_RESOLVE: "reports.resolve",

  CALLS_READ: "calls.read",
  CALLS_TERMINATE: "calls.terminate",

  AI_ANALYTICS_READ: "ai.analytics.read",
  AI_QUOTAS_READ: "ai.quotas.read",
  AI_QUOTAS_UPDATE: "ai.quotas.update",
  AI_FEATURES_MANAGE: "ai.features.manage",

  STORIES_READ: "stories.read",
  STORIES_DELETE: "stories.delete",

  NOTIFICATIONS_READ: "notifications.read",
  NOTIFICATIONS_BROADCAST: "notifications.broadcast",

  STICKERS_MANAGE: "stickers.manage",
  GIFTS_MANAGE: "gifts.manage",
  BADGES_MANAGE: "badges.manage",

  AUDIT_READ: "audit.read",
  AUDIT_EXPORT: "audit.export",

  SETTINGS_READ: "settings.read",
  SETTINGS_UPDATE: "settings.update",

  ANALYTICS_READ: "analytics.read",
  ANALYTICS_EXPORT: "analytics.export",

  ADMINS_READ: "admins.read",
  ADMINS_CREATE: "admins.create",
  ADMINS_UPDATE: "admins.update",
  ADMINS_DEACTIVATE: "admins.deactivate",
  ADMINS_ROLES_ASSIGN: "admins.roles.assign",
  ADMINS_PERMISSIONS_MANAGE: "admins.permissions.manage",

  SYSTEM_HEALTH_READ: "system.health.read",
  SECURITY_READ: "security.read",
  SECURITY_EXPORT: "security.export",
  SECURITY_MANAGE: "security.manage",
  LANDING_CONTENT_READ: "landing.content.read",
  LANDING_CONTENT_UPDATE: "landing.content.update",
  LANDING_CONTENT_PUBLISH: "landing.content.publish",
});

export const ALL_REGISTERED_PERMISSIONS = Object.freeze(
  Object.values(PERMISSIONS),
);

const REGISTERED_SET = new Set(ALL_REGISTERED_PERMISSIONS);

export const PERMISSION_CATEGORIES = Object.freeze({
  "Core & Analytics": [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.ANALYTICS_READ,
    PERMISSIONS.ANALYTICS_EXPORT,
  ],
  "Users & Sessions": [
    PERMISSIONS.USERS_READ,
    PERMISSIONS.USERS_UPDATE,
    PERMISSIONS.USERS_SUSPEND,
    PERMISSIONS.USERS_BAN,
    PERMISSIONS.USERS_DEACTIVATE,
    PERMISSIONS.USERS_DELETE,
    PERMISSIONS.SESSIONS_READ,
    PERMISSIONS.SESSIONS_REVOKE,
  ],
  "Groups, Moderation & Content": [
    PERMISSIONS.GROUPS_READ,
    PERMISSIONS.GROUPS_MODERATE,
    PERMISSIONS.GROUPS_DELETE,
    PERMISSIONS.REPORTS_READ,
    PERMISSIONS.REPORTS_ASSIGN,
    PERMISSIONS.REPORTS_RESOLVE,
    PERMISSIONS.STORIES_READ,
    PERMISSIONS.STORIES_DELETE,
  ],
  "Communications & AI": [
    PERMISSIONS.CALLS_READ,
    PERMISSIONS.CALLS_TERMINATE,
    PERMISSIONS.AI_ANALYTICS_READ,
    PERMISSIONS.AI_QUOTAS_READ,
    PERMISSIONS.AI_QUOTAS_UPDATE,
    PERMISSIONS.AI_FEATURES_MANAGE,
    PERMISSIONS.NOTIFICATIONS_READ,
    PERMISSIONS.NOTIFICATIONS_BROADCAST,
  ],
  Economy: [
    PERMISSIONS.GIFTS_MANAGE,
    PERMISSIONS.BADGES_MANAGE,
    PERMISSIONS.STICKERS_MANAGE,
  ],
  "Governance, Security & System": [
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.AUDIT_EXPORT,
    PERMISSIONS.SYSTEM_HEALTH_READ,
    PERMISSIONS.SECURITY_READ,
    PERMISSIONS.SECURITY_EXPORT,
    PERMISSIONS.SECURITY_MANAGE,
    PERMISSIONS.LANDING_CONTENT_READ,
    PERMISSIONS.LANDING_CONTENT_UPDATE,
    PERMISSIONS.LANDING_CONTENT_PUBLISH,
    PERMISSIONS.SETTINGS_READ,
    PERMISSIONS.SETTINGS_UPDATE,
  ],
  "Admin Identity & RBAC": [
    PERMISSIONS.ADMINS_READ,
    PERMISSIONS.ADMINS_CREATE,
    PERMISSIONS.ADMINS_UPDATE,
    PERMISSIONS.ADMINS_DEACTIVATE,
    PERMISSIONS.ADMINS_ROLES_ASSIGN,
    PERMISSIONS.ADMINS_PERMISSIONS_MANAGE,
  ],
});

const CATEGORY_LOOKUP = Object.freeze(
  Object.fromEntries(
    Object.entries(PERMISSION_CATEGORIES).flatMap(([category, list]) =>
      list.map((perm) => [perm, category]),
    ),
  ),
);

const METADATA_RAW = {
  "dashboard.read": { name: "Read Admin Dashboard", description: "View permission-scoped administrative overview metrics and charts.", module: "dashboard", risk: "low", accessType: "read" },
  "users.read": { name: "Read Users", description: "Search, filter, and inspect user profiles and account metadata.", module: "users", risk: "low", accessType: "read" },
  "users.update": { name: "Update Users", description: "Modify permitted user profile fields (name, username, bio, verified flag).", module: "users", risk: "medium", accessType: "write" },
  "users.suspend": { name: "Suspend / Reactivate Users", description: "Temporarily suspend active accounts or reactivate suspended accounts.", module: "users", risk: "high", accessType: "write" },
  "users.ban": { name: "Ban Users", description: "Permanently ban offending accounts and terminate all sessions.", module: "users", risk: "high", accessType: "write" },
  "users.deactivate": { name: "Deactivate Users", description: "Administratively deactivate user accounts and revoke active sessions.", module: "users", risk: "high", accessType: "write" },
  "users.delete": { name: "Delete Users", description: "Permanently purge a user account and clean up related data.", module: "users", risk: "critical", accessType: "write" },
  "sessions.read": { name: "Read Sessions", description: "View active and historical login sessions across user accounts.", module: "sessions", risk: "medium", accessType: "read" },
  "sessions.revoke": { name: "Revoke Sessions", description: "Forcibly revoke single sessions or all sessions for a target user.", module: "sessions", risk: "high", accessType: "write" },
  "groups.read": { name: "Read Groups", description: "List and inspect group metadata without accessing wrapped E2EE keys.", module: "groups", risk: "low", accessType: "read" },
  "groups.moderate": { name: "Moderate Groups", description: "Suspend or reactivate groups violating platform policies.", module: "groups", risk: "high", accessType: "write" },
  "groups.delete": { name: "Delete Groups", description: "Permanently delete a group workspace.", module: "groups", risk: "critical", accessType: "write" },
  "reports.read": { name: "Read Moderation Reports", description: "Inspect abuse reports and AI moderation queue items.", module: "moderation", risk: "low", accessType: "read" },
  "reports.assign": { name: "Assign Reports", description: "Assign or claim abuse reports for investigation.", module: "moderation", risk: "medium", accessType: "write" },
  "reports.resolve": { name: "Resolve Reports", description: "Dismiss or resolve reports and record enforcement outcomes.", module: "moderation", risk: "high", accessType: "write" },
  "calls.read": { name: "Read Calls", description: "View 1:1 and group call logs and active call snapshots.", module: "calls", risk: "low", accessType: "read" },
  "calls.terminate": { name: "Terminate Live Calls", description: "Force-disconnect an active 1:1 or group call room.", module: "calls", risk: "high", accessType: "write" },
  "ai.analytics.read": { name: "Read AI Analytics", description: "Monitor monthly AI request counters, Gemini status, and AI moderation stats.", module: "ai", risk: "low", accessType: "read" },
  "ai.quotas.read": { name: "Read AI Quotas", description: "Inspect per-user monthly AI quota limits and usage.", module: "ai", risk: "low", accessType: "read" },
  "ai.quotas.update": { name: "Update AI Quotas", description: "Adjust monthly AI text, image, voice, and analysis quotas per user.", module: "ai", risk: "medium", accessType: "write" },
  "ai.features.manage": { name: "Manage AI Features", description: "Enable or disable global platform AI assistant availability.", module: "ai", risk: "high", accessType: "write" },
  "stories.read": { name: "Read Stories Metadata", description: "Inspect active 24h story listings for safety review.", module: "stories", risk: "low", accessType: "read" },
  "stories.delete": { name: "Delete Violating Stories", description: "Remove policy-violating active stories.", module: "stories", risk: "medium", accessType: "write" },
  "notifications.read": { name: "Read Notifications Analytics", description: "View in-app notification delivery summaries.", module: "notifications", risk: "low", accessType: "read" },
  "notifications.broadcast": { name: "Broadcast Notifications", description: "Send system announcement or maintenance notifications to targeted users.", module: "notifications", risk: "high", accessType: "write" },
  "stickers.manage": { name: "Manage Stickers", description: "Create, update, and manage sticker packs via /stickers/admin.", module: "economy", risk: "medium", accessType: "write" },
  "gifts.manage": { name: "Manage Gifts & Wallets", description: "Manage virtual gifts catalog and credit gift wallet coins.", module: "economy", risk: "high", accessType: "write" },
  "badges.manage": { name: "Manage Badges", description: "Create, award, and revoke user profile badges.", module: "economy", risk: "medium", accessType: "write" },
  "audit.read": { name: "Read Admin Audit Logs", description: "Inspect immutable append-only administrative audit trails.", module: "audit", risk: "medium", accessType: "read" },
  "audit.export": { name: "Export Admin Audit Logs", description: "Export sanitized audit log records.", module: "audit", risk: "high", accessType: "read" },
  "settings.read": { name: "Read Platform Settings", description: "View global maintenance, registration, and feature flags.", module: "settings", risk: "low", accessType: "read" },
  "settings.update": { name: "Update Platform Settings", description: "Modify global platform configuration (requires recent MFA).", module: "settings", risk: "critical", accessType: "write" },
  "analytics.read": { name: "Read Platform Analytics", description: "View growth charts, DAU/MAU, messaging volume, and group distributions.", module: "analytics", risk: "low", accessType: "read" },
  "analytics.export": { name: "Export Platform Analytics", description: "Download aggregated analytics CSV exports.", module: "analytics", risk: "medium", accessType: "read" },
  "admins.read": { name: "Read Administrators", description: "List administrator accounts, invitations, and role summaries.", module: "admins", risk: "medium", accessType: "read" },
  "admins.create": { name: "Invite Administrators", description: "Issue signed single-use admin onboarding invitations.", module: "admins", risk: "critical", accessType: "write" },
  "admins.update": { name: "Update Administrators", description: "Update administrator account attributes.", module: "admins", risk: "high", accessType: "write" },
  "admins.deactivate": { name: "Deactivate / Activate Admins", description: "Suspend or restore admin accounts (last Super Admin protected).", module: "admins", risk: "critical", accessType: "write" },
  "admins.roles.assign": { name: "Assign Admin Roles", description: "Assign or revoke multi-role memberships on admin accounts.", module: "admins", risk: "critical", accessType: "write" },
  "admins.permissions.manage": { name: "Manage Permission Overrides", description: "Grant explicit permission additions or apply explicit denials.", module: "admins", risk: "critical", accessType: "write" },
  "system.health.read": { name: "Read System Health", description: "Inspect MongoDB, uptime, memory, and Socket.IO health metrics.", module: "system", risk: "low", accessType: "read" },
  "security.read": { name: "Read Security Operations", description: "Inspect security event logs, 2FA compliance, and revoked session metrics.", module: "security", risk: "medium", accessType: "read" },
  "security.export": { name: "Export Security Events", description: "Export sanitized security event logs as CSV or JSON.", module: "security", risk: "high", accessType: "read" },
  "security.manage": { name: "Manage Security Controls", description: "Access security telemetry and security incident workflows.", module: "security", risk: "critical", accessType: "write" },
  "landing.content.read": { name: "Read Landing Content", description: "View landing page draft and published content in the CMS.", module: "landing", risk: "low", accessType: "read" },
  "landing.content.update": { name: "Edit Landing Content", description: "Create and edit landing page drafts.", module: "landing", risk: "medium", accessType: "write" },
  "landing.content.publish": { name: "Publish Landing Content", description: "Publish or unpublish public landing page content; recent MFA required.", module: "landing", risk: "high", accessType: "write" },
};

export const PERMISSION_METADATA = Object.freeze(
  Object.fromEntries(
    ALL_REGISTERED_PERMISSIONS.map((id) => {
      const def = METADATA_RAW[id] || {
        name: id,
        description: id,
        module: "other",
        risk: "medium",
        accessType: "read",
      };
      return [
        id,
        Object.freeze({
          id,
          ...def,
          operationType: id.endsWith(".delete") ? "delete" : def.accessType,
          category: CATEGORY_LOOKUP[id] || "Other",
          implemented: true,
        }),
      ];
    }),
  ),
);

export const isRegisteredPermission = (perm) => REGISTERED_SET.has(perm);

export const filterRegisteredPermissions = (perms = []) =>
  Array.from(
    new Set(
      (Array.isArray(perms) ? perms : []).filter((p) => REGISTERED_SET.has(p)),
    ),
  );
