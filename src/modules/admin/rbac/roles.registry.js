export const ADMIN_ROLES = Object.freeze([
  "super_admin",
  "admin",
  "user_admin",
  "moderator",
  "support_admin",
  "ai_ops_admin",
  "security_admin",
  "analytics_viewer",
]);

export const EXCLUSIVE_ADMIN_ROLES = new Set(["super_admin"]);

export const ROLE_METADATA = Object.freeze({
  super_admin: {
    label: "Super Admin",
    exclusive: true,
    description:
      "Exclusive highest authority receiving all registered platform permissions, role governance, bootstrap control, and Super Admin operations.",
  },
  admin: {
    label: "Administrator",
    exclusive: false,
    description:
      "Base administrator role carrying no automatic permissions; requires explicit permission grants from a Super Admin.",
  },
  user_admin: {
    label: "User Management Admin",
    exclusive: false,
    description:
      "Manages user accounts, profile updates, suspensions, bans, and session revocation.",
  },
  moderator: {
    label: "Moderation Admin",
    exclusive: false,
    description:
      "Reviews and resolves abuse reports, moderates groups, and removes violating 24h stories.",
  },
  support_admin: {
    label: "Support Admin",
    exclusive: false,
    description:
      "Read-only support visibility across users, sessions, reports, and notifications.",
  },
  ai_ops_admin: {
    label: "AI Operations Admin",
    exclusive: false,
    description:
      "Monitors AI analytics, monthly user AI quotas, and AI quota updates.",
  },
  security_admin: {
    label: "Security Admin",
    exclusive: false,
    description:
      "Monitors security events, revokes compromised sessions, reads/exports audit logs, and checks system health.",
  },
  analytics_viewer: {
    label: "Analytics Viewer",
    exclusive: false,
    description:
      "Read-only access to dashboard KPIs, analytics reports, call metrics, and AI analytics.",
  },
});

export const isValidAdminRole = (role) => ADMIN_ROLES.includes(role);
