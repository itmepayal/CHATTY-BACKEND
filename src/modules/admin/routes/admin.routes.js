import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { validate } from "../../../middlewares/validation/validate.middleware.js";
import {
  loginBodySchema,
  twoFactorVerifyLoginBodySchema,
} from "../../auth/validations/auth.validation.js";
import {
  adminRateLimiter,
  adminLoginRateLimiter,
  adminSensitiveActionRateLimiter,
  requireAdminAuth,
  requireAdminStatus,
  requireAdminPermission,
  requireAllAdminPermissions,
  requireSuperAdmin,
  preventSelfPrivilegeEscalation,
  requireRecentMfa,
} from "../middleware/admin-auth.middleware.js";
import { createRateLimiter, defaultUserKeyGenerator } from "../../../middlewares/rateLimit/rate-limit.factory.js";

const healthProbeRateLimiter = createRateLimiter({
  windowMs: 10 * 1000,
  max: 1,
  keyGenerator: defaultUserKeyGenerator,
  message: "Please wait 10 seconds between manual health probes.",
});

const securityExportRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 5,
  keyGenerator: defaultUserKeyGenerator,
  message: "Export rate limit exceeded. Please wait before exporting again.",
});
import { PERMISSIONS } from "../rbac/permissions.registry.js";
import * as bootstrapController from "../bootstrap/admin-bootstrap.controller.js";
import * as adminAuthController from "../auth/admin-auth.controller.js";
import * as dashboardController from "../dashboard/admin-dashboard.controller.js";
import * as usersController from "../users/admin-users.controller.js";
import * as sessionsController from "../sessions/admin-sessions.controller.js";
import * as rolesController from "../roles/admin-roles.controller.js";
import * as govController from "../admins/admin-governance.controller.js";
import * as groupsController from "../groups/admin-groups.controller.js";
import * as moderationController from "../moderation/admin-moderation.controller.js";
import * as callsController from "../calls/admin-calls.controller.js";
import * as aiController from "../ai/admin-ai.controller.js";
import * as storiesController from "../stories/admin-stories.controller.js";
import * as notificationsController from "../notifications/admin-notifications.controller.js";
import * as analyticsController from "../analytics/admin-analytics.controller.js";
import * as auditController from "../audit/admin-audit.controller.js";
import * as securityController from "../security/admin-security.controller.js";
import * as systemController from "../system/admin-system.controller.js";
import * as settingsController from "../settings/admin-settings.controller.js";
import * as coinEconomyController from "../../gifts/controllers/coin-economy.controller.js";

const router = Router();

// One-time Super Admin Bootstrap (strictly secret-gated + atomic)
router.get("/bootstrap/status", bootstrapController.getBootstrapStatus);
router.post(
  "/bootstrap",
  adminLoginRateLimiter,
  validate(bootstrapController.bootstrapSchema, "body"),
  bootstrapController.bootstrapSuperAdmin,
);

// Public Admin Auth routes (rate limited)
router.post(
  "/auth/login",
  adminLoginRateLimiter,
  validate(loginBodySchema, "body"),
  adminAuthController.adminLogin,
);
router.post(
  "/auth/verify-2fa",
  adminLoginRateLimiter,
  validate(twoFactorVerifyLoginBodySchema, "body"),
  adminAuthController.adminVerify2FA,
);
router.post(
  "/auth/enroll-mfa",
  adminLoginRateLimiter,
  validate(adminAuthController.enrollAdminMfaSchema, "body"),
  adminAuthController.enrollAdminMfa,
);
router.post("/auth/refresh", adminLoginRateLimiter, adminAuthController.adminRefresh);

// Public non-sensitive runtime platform configuration (exempt from maintenance lockouts)
router.get("/settings/public", settingsController.getPublicPlatformSettings);

// Authenticated non-admin invitation acceptance (matches authenticated user email + 2FA)
router.post(
  "/admin-invitations/accept",
  adminLoginRateLimiter,
  authMiddleware,
  validate(govController.acceptInvitationSchema, "body"),
  govController.acceptInvitation,
);

// Protected Zero-Trust Admin Portal routes
router.use(authMiddleware, requireAdminAuth, requireAdminStatus, adminRateLimiter);

router.get("/auth/me", adminAuthController.getAdminMe);

// Coin economy controls reuse the existing gifts.manage permission.
router.get("/coin-economy/config", requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), coinEconomyController.getAdminConfig);
router.patch("/coin-economy/config", adminSensitiveActionRateLimiter, requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), validate(coinEconomyController.configSchema, "body"), coinEconomyController.patchAdminConfig);
router.get("/coin-economy/campaigns", requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), coinEconomyController.getAdminCampaigns);
router.post("/coin-economy/campaigns", adminSensitiveActionRateLimiter, requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), validate(coinEconomyController.campaignSchema, "body"), coinEconomyController.createAdminCampaign);
router.patch("/coin-economy/campaigns/:campaignId", adminSensitiveActionRateLimiter, requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), validate(coinEconomyController.campaignStatusSchema, "body"), coinEconomyController.setCampaignStatus);
router.post("/coin-economy/adjust", adminSensitiveActionRateLimiter, requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), validate(coinEconomyController.adjustmentSchema, "body"), coinEconomyController.adjustUserCoins);
router.post("/coin-economy/grants", adminSensitiveActionRateLimiter, requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), validate(coinEconomyController.groupGrantSchema, "body"), coinEconomyController.grantGroupCoins);
router.get("/coin-economy/monitor", requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), coinEconomyController.getRewardMonitor);
router.get("/coin-economy/users/:userId/wallet", requireAdminPermission(PERMISSIONS.GIFTS_MANAGE), coinEconomyController.getAdminUserWallet);
router.post(
  "/auth/reverify-mfa",
  adminLoginRateLimiter,
  validate(adminAuthController.reverifyMfaSchema, "body"),
  adminAuthController.reverifyAdminMfa,
);
router.post("/auth/logout", adminAuthController.adminLogout);

// Dashboard
router.get(
  "/dashboard",
  requireAdminPermission(PERMISSIONS.DASHBOARD_READ),
  dashboardController.getDashboard,
);

// RBAC Machine-Readable Matrix & Role Assignments
router.get(
  "/rbac/matrix",
  requireAdminPermission([
    PERMISSIONS.ADMINS_READ,
    PERMISSIONS.ADMINS_ROLES_ASSIGN,
  ]),
  rolesController.getRolesMatrix,
);
router.post(
  "/rbac/simulate",
  requireAdminPermission([
    PERMISSIONS.ADMINS_READ,
    PERMISSIONS.ADMINS_ROLES_ASSIGN,
  ]),
  validate(rolesController.simulatePolicySchema, "body"),
  rolesController.simulatePolicy,
);
router.get(
  "/roles",
  requireAdminPermission([PERMISSIONS.ADMINS_READ, PERMISSIONS.ADMINS_ROLES_ASSIGN]),
  rolesController.getRolesMatrix,
);
router.patch(
  "/roles/:userId",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAllAdminPermissions([PERMISSIONS.ADMINS_ROLES_ASSIGN]),
  preventSelfPrivilegeEscalation("userId"),
  requireRecentMfa,
  validate(rolesController.assignRoleSchema, "body"),
  rolesController.assignUserAdminRole,
);

// Enterprise Admin Governance & Invitations
router.post(
  "/admins/invitations",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.ADMINS_CREATE),
  requireRecentMfa,
  validate(govController.createInvitationSchema, "body"),
  govController.createInvitation,
);
router.get(
  "/admins/invitations",
  requireAdminPermission(PERMISSIONS.ADMINS_READ),
  govController.listInvitations,
);
router.post(
  "/admin-invitations/resend",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.ADMINS_CREATE),
  validate(govController.resendInvitationSchema, "body"),
  govController.resendInvitation,
);
router.post(
  "/admin-invitations/:invitationId/copy-link",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.ADMINS_CREATE),
  requireRecentMfa,
  govController.copyInviteLink,
);
router.delete(
  "/admin-invitations/:invitationId",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.ADMINS_DEACTIVATE),
  govController.cancelInvitation,
);

router.get(
  "/admins",
  requireAdminPermission(PERMISSIONS.ADMINS_READ),
  govController.listAdmins,
);
router.get(
  "/admins/:adminId",
  requireAdminPermission(PERMISSIONS.ADMINS_READ),
  govController.getAdminDetails,
);
router.patch(
  "/admins/:adminId/roles",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.ADMINS_ROLES_ASSIGN),
  preventSelfPrivilegeEscalation("adminId"),
  requireRecentMfa,
  validate(govController.updateAdminRolesSchema, "body"),
  govController.updateAdminRoles,
);
router.patch(
  "/admins/:adminId/permissions",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.ADMINS_PERMISSIONS_MANAGE),
  preventSelfPrivilegeEscalation("adminId"),
  requireRecentMfa,
  validate(govController.updateAdminPermissionsSchema, "body"),
  govController.updateAdminPermissions,
);
router.patch(
  "/admins/:adminId/status",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.ADMINS_DEACTIVATE),
  preventSelfPrivilegeEscalation("adminId"),
  requireRecentMfa,
  validate(govController.updateAdminStatusSchema, "body"),
  govController.updateAdminStatus,
);
router.post(
  "/admins/:adminId/revoke-sessions",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.SESSIONS_REVOKE),
  preventSelfPrivilegeEscalation("adminId"),
  requireRecentMfa,
  govController.revokeAdminSessions,
);
router.get(
  "/admins/:adminId/audit-logs",
  requireAllAdminPermissions([PERMISSIONS.ADMINS_READ, PERMISSIONS.AUDIT_READ]),
  govController.getAdminAuditLogs,
);

// User Management
router.get(
  "/users",
  requireAdminPermission(PERMISSIONS.USERS_READ),
  usersController.listUsers,
);
router.get(
  "/users/:userId",
  requireAdminPermission(PERMISSIONS.USERS_READ),
  usersController.getUserDetails,
);
router.patch(
  "/users/:userId",
  requireAdminPermission(PERMISSIONS.USERS_UPDATE),
  validate(usersController.updateUserSchema, "body"),
  usersController.updateUser,
);
router.post(
  "/users/:userId/suspend",
  requireAdminPermission(PERMISSIONS.USERS_SUSPEND),
  validate(usersController.statusActionSchema, "body"),
  usersController.suspendUser,
);
router.post(
  "/users/:userId/reactivate",
  requireAdminPermission(PERMISSIONS.USERS_SUSPEND),
  usersController.reactivateUser,
);
router.post(
  "/users/:userId/ban",
  requireAdminPermission(PERMISSIONS.USERS_BAN),
  validate(usersController.statusActionSchema, "body"),
  usersController.banUser,
);
router.post(
  "/users/:userId/deactivate",
  requireAdminPermission(PERMISSIONS.USERS_DEACTIVATE),
  validate(usersController.statusActionSchema, "body"),
  usersController.deactivateUser,
);
router.delete(
  "/users/:userId",
  requireAdminPermission(PERMISSIONS.USERS_DELETE),
  requireRecentMfa,
  validate(usersController.deleteUserSchema, "body"),
  usersController.deleteUser,
);
router.get(
  "/users/:userId/sessions",
  requireAdminPermission([PERMISSIONS.USERS_READ, PERMISSIONS.SESSIONS_READ]),
  usersController.getUserSessions,
);
router.get(
  "/users/:userId/audit-logs",
  requireAdminPermission([PERMISSIONS.USERS_READ, PERMISSIONS.AUDIT_READ]),
  usersController.getUserAuditLogs,
);

// Session Management
router.get(
  "/sessions",
  requireAdminPermission(PERMISSIONS.SESSIONS_READ),
  sessionsController.listSessions,
);
router.post(
  "/sessions/:sessionId/revoke",
  requireAdminPermission(PERMISSIONS.SESSIONS_REVOKE),
  validate(sessionsController.revokeReasonSchema, "body"),
  sessionsController.revokeSession,
);
router.post(
  "/users/:userId/sessions/revoke-all",
  requireAdminPermission(PERMISSIONS.SESSIONS_REVOKE),
  validate(sessionsController.revokeReasonSchema, "body"),
  sessionsController.revokeAllUserSessions,
);

// Groups
router.get(
  "/groups/summary",
  requireAdminPermission(PERMISSIONS.GROUPS_READ),
  groupsController.getGroupsSummary,
);
router.get(
  "/groups/analytics",
  requireAdminPermission([PERMISSIONS.GROUPS_READ, PERMISSIONS.ANALYTICS_READ]),
  groupsController.getGroupsAnalytics,
);
router.get(
  "/groups/export",
  requireAdminPermission(PERMISSIONS.GROUPS_READ),
  securityExportRateLimiter,
  groupsController.exportGroupsCsv,
);
router.get(
  "/groups/moderation",
  requireAdminPermission([PERMISSIONS.GROUPS_READ, PERMISSIONS.REPORTS_READ]),
  groupsController.getGroupModerationWorkspace,
);
router.patch(
  "/groups/moderation/:reportId",
  requireAdminPermission(PERMISSIONS.REPORTS_RESOLVE),
  validate(groupsController.moderationUpdateSchema, "body"),
  groupsController.updateGroupModerationReport,
);
router.get(
  "/groups/security",
  requireAdminPermission([PERMISSIONS.GROUPS_READ, PERMISSIONS.SECURITY_READ]),
  groupsController.getGroupSecurityEvents,
);
router.get(
  "/groups/audit",
  requireAdminPermission([PERMISSIONS.GROUPS_READ, PERMISSIONS.AUDIT_READ]),
  groupsController.getGroupAuditLogs,
);
router.post(
  "/groups/bulk",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  adminSensitiveActionRateLimiter,
  validate(groupsController.bulkGroupsSchema, "body"),
  groupsController.bulkGroupsAction,
);
router.get(
  "/groups",
  requireAdminPermission(PERMISSIONS.GROUPS_READ),
  groupsController.listGroups,
);
router.get(
  "/groups/:groupId",
  requireAdminPermission(PERMISSIONS.GROUPS_READ),
  groupsController.getGroupDetails,
);
router.get(
  "/groups/:groupId/security",
  requireAdminPermission([PERMISSIONS.GROUPS_READ, PERMISSIONS.SECURITY_READ]),
  groupsController.getGroupSecurityEvents,
);
router.get(
  "/groups/:groupId/audit",
  requireAdminPermission([PERMISSIONS.GROUPS_READ, PERMISSIONS.AUDIT_READ]),
  groupsController.getGroupAuditLogs,
);
router.patch(
  "/groups/:groupId/config",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.updateConfigSchema, "body"),
  groupsController.updateGroupConfig,
);
router.post(
  "/groups/:groupId/restrict",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.restrictGroupSchema, "body"),
  groupsController.restrictGroup,
);
router.post(
  "/groups/:groupId/suspend",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.suspendGroupSchema, "body"),
  groupsController.suspendGroup,
);
router.post(
  "/groups/:groupId/restore",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.restoreGroupSchema, "body"),
  groupsController.reactivateGroup,
);
router.post(
  "/groups/:groupId/reactivate",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  groupsController.reactivateGroup,
);
router.post(
  "/groups/:groupId/archive",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.archiveGroupSchema, "body"),
  groupsController.archiveGroup,
);
router.post(
  "/groups/:groupId/members/:userId/remove",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.memberReasonSchema, "body"),
  groupsController.removeMember,
);
router.post(
  "/groups/:groupId/members/:userId/suspend",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.memberReasonSchema, "body"),
  groupsController.suspendMember,
);
router.post(
  "/groups/:groupId/members/:userId/restore",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.memberReasonSchema, "body"),
  groupsController.restoreMember,
);
router.patch(
  "/groups/:groupId/members/:userId/role",
  requireAdminPermission(PERMISSIONS.GROUPS_MODERATE),
  validate(groupsController.memberRoleSchema, "body"),
  groupsController.changeMemberRole,
);
router.post(
  "/groups/:groupId/transfer-ownership",
  requireSuperAdmin,
  requireRecentMfa,
  validate(groupsController.transferOwnershipSchema, "body"),
  groupsController.transferOwnership,
);
router.delete(
  "/groups/:groupId",
  requireAdminPermission(PERMISSIONS.GROUPS_DELETE),
  requireRecentMfa,
  validate(groupsController.deleteGroupSchema, "body"),
  groupsController.deleteGroupByAdmin,
);

// Moderation Reports & AI Reports
router.get(
  "/moderation/reports",
  requireAdminPermission(PERMISSIONS.REPORTS_READ),
  moderationController.listReports,
);
router.get(
  "/moderation/reports/:reportId",
  requireAdminPermission(PERMISSIONS.REPORTS_READ),
  moderationController.getReportDetails,
);
router.post(
  "/moderation/reports/:reportId/assign",
  requireAdminPermission(PERMISSIONS.REPORTS_ASSIGN),
  validate(moderationController.assignReportSchema, "body"),
  moderationController.assignReport,
);
router.patch(
  "/moderation/reports/:reportId",
  requireAdminPermission(PERMISSIONS.REPORTS_RESOLVE),
  validate(moderationController.updateReportSchema, "body"),
  moderationController.resolveReport,
);
router.post(
  "/moderation/reports/:reportId/escalate",
  requireAdminPermission([PERMISSIONS.REPORTS_ASSIGN, PERMISSIONS.REPORTS_RESOLVE]),
  validate(moderationController.escalateSchema, "body"),
  moderationController.escalateReport,
);
router.post(
  "/moderation/reports/:reportId/reopen",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  validate(moderationController.reopenReportSchema, "body"),
  moderationController.reopenReport,
);
router.get(
  "/moderation/ai-reports",
  requireAdminPermission([PERMISSIONS.REPORTS_READ, PERMISSIONS.AI_ANALYTICS_READ]),
  moderationController.listAiModerationReports,
);
router.get(
  "/moderation/ai-reports/:reportId",
  requireAdminPermission([PERMISSIONS.REPORTS_READ, PERMISSIONS.AI_ANALYTICS_READ]),
  moderationController.getAiModerationReportDetails,
);
router.patch(
  "/moderation/ai-reports/:reportId",
  requireAdminPermission([PERMISSIONS.REPORTS_RESOLVE, PERMISSIONS.AI_QUOTAS_UPDATE]),
  validate(moderationController.updateAiReportSchema, "body"),
  moderationController.updateAiModerationReport,
);
router.post(
  "/moderation/ai-reports/:reportId/escalate",
  requireAdminPermission([PERMISSIONS.REPORTS_RESOLVE, PERMISSIONS.AI_QUOTAS_UPDATE]),
  validate(moderationController.escalateSchema, "body"),
  moderationController.escalateAiModerationReport,
);

// Calls
router.get(
  "/calls/summary",
  requireAdminPermission(PERMISSIONS.CALLS_READ),
  callsController.getCallsSummary,
);
router.get(
  "/calls/live",
  requireAdminPermission(PERMISSIONS.CALLS_READ),
  callsController.getActiveCalls,
);
router.get(
  "/calls/active",
  requireAdminPermission(PERMISSIONS.CALLS_READ),
  callsController.getActiveCalls,
);
router.get(
  "/calls/export",
  requireAdminPermission(PERMISSIONS.CALLS_READ),
  securityExportRateLimiter,
  callsController.exportCallsCsv,
);
router.get(
  "/calls",
  requireAdminPermission(PERMISSIONS.CALLS_READ),
  callsController.getCallsOverview,
);
router.get(
  "/calls/:id",
  requireAdminPermission(PERMISSIONS.CALLS_READ),
  callsController.getCallDetails,
);
router.post(
  "/calls/:id/end",
  requireAdminPermission(PERMISSIONS.CALLS_TERMINATE),
  adminSensitiveActionRateLimiter,
  requireRecentMfa,
  validate(callsController.endCallSchema, "body"),
  callsController.endCallByAdmin,
);
router.post(
  "/calls/:callId/terminate",
  requireAdminPermission(PERMISSIONS.CALLS_TERMINATE),
  adminSensitiveActionRateLimiter,
  requireRecentMfa,
  validate(callsController.terminateCallSchema, "body"),
  callsController.terminateCall,
);

// AI Operations & Super Admin Control Center
router.get(
  "/ai",
  requireAdminPermission([PERMISSIONS.AI_ANALYTICS_READ, PERMISSIONS.AI_QUOTAS_READ]),
  aiController.getAiOverview,
);
router.get(
  "/ai/users",
  requireAdminPermission([PERMISSIONS.AI_ANALYTICS_READ, PERMISSIONS.AI_QUOTAS_READ]),
  aiController.listUsersUsage,
);
router.get(
  "/ai/users/:userId",
  requireAdminPermission([PERMISSIONS.AI_ANALYTICS_READ, PERMISSIONS.AI_QUOTAS_READ]),
  aiController.getUserDetail,
);
router.get(
  "/ai/logs",
  requireAdminPermission(PERMISSIONS.AI_ANALYTICS_READ),
  aiController.listRequestLogs,
);
router.get(
  "/ai/audit-logs",
  requireAdminPermission([PERMISSIONS.AI_ANALYTICS_READ, PERMISSIONS.AUDIT_READ]),
  aiController.listAuditLogs,
);
router.patch(
  "/ai/quotas/:userId",
  requireAdminPermission(PERMISSIONS.AI_QUOTAS_UPDATE),
  validate(aiController.updateAiQuotaSchema, "body"),
  aiController.updateAiUserQuota,
);
router.patch(
  "/ai/quotas-defaults",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  validate(aiController.updateQuotaPolicySchema, "body"),
  aiController.updateQuotaPolicy,
);
router.patch(
  "/ai/feature-availability",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.AI_FEATURES_MANAGE),
  validate(aiController.updateAiFeatureSchema, "body"),
  aiController.updateAiFeatureAvailability,
);
router.patch(
  "/ai/features/:featureKey",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.AI_FEATURES_MANAGE),
  validate(aiController.updateFeaturePolicySchema, "body"),
  aiController.updateFeaturePolicy,
);
router.patch(
  "/ai/users/:userId/restriction",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.AI_FEATURES_MANAGE),
  validate(aiController.updateUserRestrictionSchema, "body"),
  aiController.updateUserRestriction,
);
router.post(
  "/ai/provider/test",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  aiController.testGeminiProvider,
);
router.patch(
  "/ai/provider/config",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  validate(aiController.updateProviderConfigSchema, "body"),
  aiController.updateProviderConfig,
);
router.post(
  "/ai/abort-active",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  validate(aiController.abortActiveAiSchema, "body"),
  aiController.abortActiveAi,
);

// Stories Moderation & Analytics
router.get(
  "/stories",
  requireAdminPermission(PERMISSIONS.STORIES_READ),
  storiesController.listActiveStories,
);
router.get(
  "/stories/audit-logs",
  requireAdminPermission(PERMISSIONS.STORIES_READ),
  requireAdminPermission(PERMISSIONS.AUDIT_READ),
  storiesController.listStoryAuditLogs,
);
router.get(
  "/stories/:storyId",
  requireAdminPermission(PERMISSIONS.STORIES_READ),
  storiesController.getStoryDetails,
);
router.delete(
  "/stories/:storyId",
  requireAdminPermission(PERMISSIONS.STORIES_DELETE),
  storiesController.deleteStoryByAdmin,
);

// Notifications & Broadcasts Control Center
router.get(
  "/notifications",
  requireAdminPermission(PERMISSIONS.NOTIFICATIONS_READ),
  notificationsController.getNotificationAnalytics,
);
router.get(
  "/notifications/audiences/preview",
  requireAdminPermission([PERMISSIONS.NOTIFICATIONS_READ, PERMISSIONS.NOTIFICATIONS_BROADCAST]),
  notificationsController.previewAudienceTargets,
);
router.get(
  "/notifications/deliveries",
  requireAdminPermission(PERMISSIONS.NOTIFICATIONS_READ),
  notificationsController.listDeliveryLogs,
);
router.get(
  "/notifications/audit-logs",
  requireAdminPermission([PERMISSIONS.NOTIFICATIONS_READ, PERMISSIONS.AUDIT_READ]),
  notificationsController.listNotificationAuditLogs,
);
router.get(
  "/notifications/broadcasts/:broadcastId",
  requireAdminPermission(PERMISSIONS.NOTIFICATIONS_READ),
  notificationsController.getBroadcastDetails,
);
router.post(
  "/notifications/broadcast",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.NOTIFICATIONS_BROADCAST),
  validate(notificationsController.broadcastNotificationSchema, "body"),
  notificationsController.broadcastSystemNotification,
);
router.patch(
  "/notifications/broadcasts/:broadcastId",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.NOTIFICATIONS_BROADCAST),
  validate(notificationsController.updateScheduledBroadcastSchema, "body"),
  notificationsController.updateScheduledBroadcast,
);
router.post(
  "/notifications/broadcasts/:broadcastId/cancel",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.NOTIFICATIONS_BROADCAST),
  validate(notificationsController.cancelBroadcastSchema, "body"),
  notificationsController.cancelBroadcast,
);
router.post(
  "/notifications/broadcasts/:broadcastId/retry-failed",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  notificationsController.retryFailedForBroadcast,
);
router.post(
  "/notifications/deliveries/:logId/retry",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  notificationsController.retryDeliveryLog,
);
router.patch(
  "/notifications/policy",
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  validate(notificationsController.updateNotificationPolicySchema, "body"),
  notificationsController.updateNotificationPolicy,
);

// Analytics & Exports
router.get(
  "/analytics",
  requireAdminPermission(PERMISSIONS.ANALYTICS_READ),
  analyticsController.getAnalytics,
);
router.get(
  "/analytics/export",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.ANALYTICS_EXPORT),
  analyticsController.exportAnalyticsCsv,
);
router.get(
  "/analytics/export-report",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.ANALYTICS_EXPORT),
  analyticsController.exportAnalyticsReport,
);
for (const section of [
  "overview",
  "users",
  "engagement",
  "messages",
  "groups",
  "calls",
  "stories",
  "notifications",
  "ai-usage",
  "security",
  "activity-heatmap",
  "retention",
]) {
  router.get(
    `/analytics/${section}`,
    requireAdminPermission(PERMISSIONS.ANALYTICS_READ),
    analyticsController.getAnalyticsSection(section),
  );
}

// Audit Logs & Security
router.get(
  "/audit-logs",
  requireAdminPermission(PERMISSIONS.AUDIT_READ),
  auditController.listAuditLogs,
);
router.get(
  "/audit-logs/export",
  securityExportRateLimiter,
  requireAdminPermission(PERMISSIONS.AUDIT_EXPORT),
  auditController.exportAuditLogs,
);
router.get(
  "/security",
  requireAdminPermission([PERMISSIONS.SECURITY_READ, PERMISSIONS.SECURITY_MANAGE]),
  securityController.getSecurityOverview,
);
router.get(
  "/security/summary",
  requireAdminPermission([PERMISSIONS.SECURITY_READ, PERMISSIONS.SECURITY_MANAGE]),
  securityController.getSecuritySummary,
);
router.get(
  "/security/events",
  requireAdminPermission([PERMISSIONS.SECURITY_READ, PERMISSIONS.SECURITY_MANAGE]),
  securityController.listSecurityEvents,
);
router.get(
  "/security/export",
  securityExportRateLimiter,
  requireAdminPermission(PERMISSIONS.SECURITY_EXPORT),
  securityController.exportSecurityEvents,
);

// System Health & Settings
router.get(
  "/system/health",
  requireAdminPermission(PERMISSIONS.SYSTEM_HEALTH_READ),
  systemController.getSystemHealth,
);
router.post(
  "/system/health/probe",
  healthProbeRateLimiter,
  requireAdminPermission(PERMISSIONS.SYSTEM_HEALTH_READ),
  systemController.probeSystemHealth,
);
router.get(
  "/system/health/history",
  requireAdminPermission(PERMISSIONS.SYSTEM_HEALTH_READ),
  systemController.getSystemHealthHistory,
);
router.get(
  "/system/health/incidents",
  requireAdminPermission(PERMISSIONS.SYSTEM_HEALTH_READ),
  systemController.getSystemHealthIncidents,
);
router.get(
  "/email/health",
  requireAdminPermission([PERMISSIONS.SYSTEM_HEALTH_READ, PERMISSIONS.ADMINS_READ]),
  systemController.getEmailHealth,
);
router.get(
  "/settings",
  requireAdminPermission([PERMISSIONS.SETTINGS_READ, PERMISSIONS.SETTINGS_UPDATE]),
  settingsController.getSystemSettings,
);
router.put(
  "/settings",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.SETTINGS_UPDATE),
  requireRecentMfa,
  validate(settingsController.updateSettingsSchema, "body"),
  settingsController.updateSystemSettings,
);
router.patch(
  "/settings",
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.SETTINGS_UPDATE),
  requireRecentMfa,
  validate(settingsController.updateSettingsSchema, "body"),
  settingsController.updateSystemSettings,
);

export default router;
