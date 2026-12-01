/**
 * @openapi
 * /admin/bootstrap/status:
 *   get:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: getAdminBootstrapStatus
 *     summary: Check whether Super Admin bootstrap has completed
 *     security: []
 *     responses:
 *       200: { description: Bootstrap status checked }
 *
 * /admin/bootstrap:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: bootstrapSuperAdmin
 *     summary: One-time atomic Super Admin bootstrap (secret-gated + 2FA)
 *     description: >
 *       Public secret-gated endpoint. Promotes an active user account to Super Admin
 *       once when ADMIN_BOOTSTRAP_SECRET matches and no active Super Admin exists.
 *       Returns 202 with pending 2FA secret if 2FA is not yet enrolled.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [bootstrapSecret, email, password]
 *             properties:
 *               bootstrapSecret: { type: string, minLength: 16 }
 *               email: { type: string, format: email }
 *               password: { type: string, minLength: 6 }
 *               totpCode: { type: string }
 *     responses:
 *       201: { description: Super Admin bootstrap completed successfully }
 *       202: { description: 2FA enrollment step required before activating Super Admin }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *       503: { $ref: '#/components/responses/ServiceUnavailable' }
 *
 * /admin/auth/login:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: adminLogin
 *     summary: Admin portal login
 *     description: Public rate-limited login endpoint for admin/super-admin accounts. May require MFA enrollment or 2FA verification.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email: { type: string, format: email }
 *               password: { type: string }
 *     responses:
 *       200: { description: Admin login successful, MFA enrollment required, or 2FA required }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/auth/verify-2fa:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: adminVerify2FA
 *     summary: Verify admin 2FA code to complete login
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [challengeToken, code]
 *             properties:
 *               challengeToken: { type: string }
 *               code: { type: string }
 *               useRecoveryCode: { type: boolean, default: false }
 *     responses:
 *       200: { description: Admin two-factor authentication verified }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/auth/enroll-mfa:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: adminEnrollMfa
 *     summary: Enroll mandatory admin MFA during login
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [enrollmentToken, code]
 *             properties:
 *               enrollmentToken: { type: string, minLength: 10 }
 *               code: { type: string, minLength: 6, maxLength: 8 }
 *     responses:
 *       200: { description: Admin MFA enrolled and authenticated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/auth/refresh:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: adminRefresh
 *     summary: Refresh admin session tokens
 *     security: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refreshToken: { type: string }
 *     responses:
 *       200: { description: Admin tokens refreshed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/settings/public:
 *   get:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: getAdminPublicPlatformSettings
 *     summary: Get public non-sensitive platform configuration (exempt from maintenance lockout)
 *     security: []
 *     responses:
 *       200: { description: Public platform configuration retrieved }
 *
 * /admin/admin-invitations/accept:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: acceptAdminInvitation
 *     summary: Accept an administrative invitation as the authenticated user
 *     description: Requires authenticated user matching the invitation email.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token: { type: string, minLength: 16 }
 *     responses:
 *       200: { description: Administrative invitation accepted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/auth/me:
 *   get:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: getAdminMe
 *     summary: Get authenticated admin profile, roles, permissions, and session MFA status
 *     description: Requires active Zero-Trust admin authentication.
 *     responses:
 *       200: { description: Admin session fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/auth/reverify-mfa:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: reverifyAdminMfa
 *     summary: Re-verify MFA for current admin session to unlock high-risk operations
 *     description: Requires active admin authentication. Refreshes `mfaVerifiedAt` on the current session.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, minLength: 4 }
 *               useRecoveryCode: { type: boolean, default: false }
 *     responses:
 *       200: { description: MFA freshness verified }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/auth/logout:
 *   post:
 *     tags: [Admin - Auth & Bootstrap]
 *     operationId: adminLogout
 *     summary: Log out of admin session
 *     description: Requires active admin authentication. Clears cookies and revokes admin session.
 *     responses:
 *       200: { description: Admin logged out successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /admin/dashboard:
 *   get:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: getAdminDashboard
 *     summary: Get admin dashboard metrics overview
 *     description: Requires `dashboard.read` permission.
 *     responses:
 *       200: { description: Dashboard metrics retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/rbac/matrix:
 *   get:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: getAdminRbacMatrix
 *     summary: Get machine-readable RBAC role-permission matrix and staff breakdown
 *     description: Requires `admins.read` or `admins.roles.assign` permission.
 *     responses:
 *       200: { description: RBAC matrix retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/rbac/simulate:
 *   post:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: simulateAdminRbacPolicy
 *     summary: Simulate effective RBAC permissions for roles, grants, and denies
 *     description: Requires `admins.read` or `admins.roles.assign` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               roles: { type: array, items: { type: string }, maxItems: 16 }
 *               permission: { type: string, nullable: true }
 *               explicitDenies: { type: array, items: { type: string }, maxItems: 64 }
 *               explicitGrants: { type: array, items: { type: string }, maxItems: 64 }
 *     responses:
 *       200: { description: RBAC policy simulation completed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/roles:
 *   get:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: getAdminRolesMatrixAlias
 *     summary: Get RBAC roles matrix (alias)
 *     description: Requires `admins.read` or `admins.roles.assign` permission.
 *     responses:
 *       200: { description: RBAC matrix retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/roles/{userId}:
 *   patch:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: assignUserAdminRole
 *     summary: Assign or revoke admin roles for a user (Super Admin only)
 *     description: Requires Super Admin role, `admins.roles.assign` permission, recent MFA, and non-self target.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               adminRole: { type: string, nullable: true }
 *               adminRoles: { type: array, items: { type: string }, maxItems: 8 }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Administrative roles updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/admins/invitations:
 *   post:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: createAdminInvitation
 *     summary: Create and send an administrative invitation (Super Admin only)
 *     description: Requires Super Admin role, `admins.create` permission, and recent MFA.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, roles]
 *             properties:
 *               email: { type: string, format: email }
 *               roles: { type: array, minItems: 1, maxItems: 8, items: { type: string } }
 *               permissions: { type: array, items: { type: string } }
 *     responses:
 *       201: { description: Administrative invitation created }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *   get:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: listAdminInvitations
 *     summary: List administrative invitations
 *     description: Requires `admins.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *     responses:
 *       200: { description: Admin invitations fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/admin-invitations/resend:
 *   post:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: resendAdminInvitation
 *     summary: Resend an administrative invitation email (Super Admin only)
 *     description: Requires Super Admin role and `admins.create` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [invitationId]
 *             properties:
 *               invitationId: { type: string }
 *     responses:
 *       200: { description: Invitation resend processed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/admin-invitations/{invitationId}/copy-link:
 *   post:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: copyAdminInviteLink
 *     summary: Generate a single-use fallback invitation link (Super Admin only)
 *     description: Requires Super Admin role, `admins.create` permission, and recent MFA. Audit logged.
 *     parameters:
 *       - in: path
 *         name: invitationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Single-use invitation link generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/admin-invitations/{invitationId}:
 *   delete:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: cancelAdminInvitation
 *     summary: Cancel a pending administrative invitation (Super Admin only)
 *     description: Requires Super Admin role and `admins.deactivate` permission.
 *     parameters:
 *       - in: path
 *         name: invitationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Invitation cancelled }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/admins:
 *   get:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: listAdmins
 *     summary: List all administrator accounts
 *     description: Requires `admins.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: role
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *     responses:
 *       200: { description: Administrators fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/admins/{adminId}:
 *   get:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: getAdminDetails
 *     summary: Get detailed administrator profile and permissions
 *     description: Requires `admins.read` permission.
 *     parameters:
 *       - in: path
 *         name: adminId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Administrator details fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/admins/{adminId}/roles:
 *   patch:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: updateAdminRoles
 *     summary: Update an administrator's roles (Super Admin only)
 *     description: Requires Super Admin role, `admins.roles.assign` permission, recent MFA, and non-self target.
 *     parameters:
 *       - in: path
 *         name: adminId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [adminRoles]
 *             properties:
 *               adminRoles: { type: array, items: { type: string }, maxItems: 8 }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: Administrative roles updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/admins/{adminId}/permissions:
 *   patch:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: updateAdminPermissions
 *     summary: Update explicit permission grants and denials for an admin (Super Admin only)
 *     description: Requires Super Admin role, `admins.permissions.manage` permission, recent MFA, and non-self target.
 *     parameters:
 *       - in: path
 *         name: adminId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               adminPermissions: { type: array, items: { type: string } }
 *               adminPermissionDenials: { type: array, items: { type: string } }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: Administrative permission overrides updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/admins/{adminId}/status:
 *   patch:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: updateAdminStatus
 *     summary: Activate, suspend, or deactivate an admin account (Super Admin only)
 *     description: Requires Super Admin role, `admins.deactivate` permission, recent MFA, and non-self target.
 *     parameters:
 *       - in: path
 *         name: adminId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [active, suspended, deactivated] }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Administrator status updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/admins/{adminId}/revoke-sessions:
 *   post:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: revokeTargetAdminSessions
 *     summary: Revoke all sessions of a target administrator (Super Admin only)
 *     description: Requires Super Admin role, `sessions.revoke` permission, recent MFA, and non-self target.
 *     parameters:
 *       - in: path
 *         name: adminId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: Administrator sessions revoked }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/admins/{adminId}/audit-logs:
 *   get:
 *     tags: [Admin - Governance & RBAC]
 *     operationId: getAdminAccountAuditLogs
 *     summary: Get audit logs involving a specific administrator
 *     description: Requires both `admins.read` and `audit.read` permissions.
 *     parameters:
 *       - in: path
 *         name: adminId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Administrator audit logs fetched }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
export {};
