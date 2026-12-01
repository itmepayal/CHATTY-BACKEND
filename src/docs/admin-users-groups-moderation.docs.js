/**
 * @openapi
 * /admin/users:
 *   get:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminListUsers
 *     summary: List platform users with filtering and pagination
 *     description: Requires `users.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *       - in: query
 *         name: role
 *         schema: { type: string }
 *     responses:
 *       200: { description: Users fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/users/{userId}:
 *   get:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminGetUserDetails
 *     summary: Get user details for admin inspection
 *     description: Requires `users.read` permission.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User details fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   patch:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminUpdateUser
 *     summary: Update user profile or verification fields
 *     description: Requires `users.update` permission.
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
 *               fullName: { type: string, minLength: 2, maxLength: 100 }
 *               username: { type: string, minLength: 3, maxLength: 40 }
 *               bio: { type: string, maxLength: 300 }
 *               verified: { type: boolean }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: User updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   delete:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminDeleteUser
 *     summary: Permanently delete a user account (recent MFA required)
 *     description: Requires `users.delete` permission and recent MFA verification.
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
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 5, maxLength: 500 }
 *               confirmEmail: { type: string, format: email }
 *     responses:
 *       200: { description: User account permanently deleted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/users/{userId}/suspend:
 *   post:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminSuspendUser
 *     summary: Suspend a user account
 *     description: Requires `users.suspend` permission.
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
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               terminateSessions: { type: boolean, default: true }
 *     responses:
 *       200: { description: User suspended }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/users/{userId}/reactivate:
 *   post:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminReactivateUser
 *     summary: Reactivate a suspended or deactivated user account
 *     description: Requires `users.suspend` permission.
 *     parameters:
 *       - in: path
 *         name: userId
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
 *       200: { description: User reactivated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/users/{userId}/ban:
 *   post:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminBanUser
 *     summary: Ban a user account and terminate sessions
 *     description: Requires `users.ban` permission.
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
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               terminateSessions: { type: boolean, default: true }
 *     responses:
 *       200: { description: User banned }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/users/{userId}/deactivate:
 *   post:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminDeactivateUser
 *     summary: Deactivate a user account
 *     description: Requires `users.deactivate` permission.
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
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               terminateSessions: { type: boolean, default: true }
 *     responses:
 *       200: { description: User deactivated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/users/{userId}/sessions:
 *   get:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminGetUserSessions
 *     summary: List sessions for a specific user
 *     description: Requires `users.read` or `sessions.read` permission.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User sessions fetched }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/users/{userId}/audit-logs:
 *   get:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminGetUserAuditLogs
 *     summary: List audit logs for a specific user
 *     description: Requires `users.read` or `audit.read` permission.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User audit logs fetched }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/sessions:
 *   get:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminListSessions
 *     summary: List all user and admin sessions
 *     description: Requires `sessions.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [active, revoked, expired, all], default: active }
 *       - in: query
 *         name: userId
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sessions fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/sessions/{sessionId}/revoke:
 *   post:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminRevokeSession
 *     summary: Revoke a single login session
 *     description: Requires `sessions.revoke` permission. Only Super Admin may revoke another Super Admin's session.
 *     parameters:
 *       - $ref: '#/components/parameters/SessionId'
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: Session revoked }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/users/{userId}/sessions/revoke-all:
 *   post:
 *     tags: [Admin - Users & Sessions]
 *     operationId: adminRevokeAllUserSessions
 *     summary: Revoke all active sessions for a user
 *     description: Requires `sessions.revoke` permission. Only Super Admin may revoke Super Admin sessions.
 *     parameters:
 *       - in: path
 *         name: userId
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
 *       200: { description: All user sessions revoked }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/groups/summary:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetGroupsSummary
 *     summary: Get group governance summary KPIs
 *     description: Requires `groups.read` permission.
 *     parameters:
 *       - in: query
 *         name: range
 *         schema: { type: string, default: 30d }
 *       - in: query
 *         name: startDate
 *         schema: { type: string }
 *       - in: query
 *         name: endDate
 *         schema: { type: string }
 *     responses:
 *       200: { description: Group governance summary fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/analytics:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetGroupsAnalytics
 *     summary: Get group governance analytics
 *     description: Requires `groups.read` or `analytics.read` permission.
 *     parameters:
 *       - in: query
 *         name: range
 *         schema: { type: string, default: 30d }
 *       - in: query
 *         name: startDate
 *         schema: { type: string }
 *       - in: query
 *         name: endDate
 *         schema: { type: string }
 *     responses:
 *       200: { description: Group analytics fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/export:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminExportGroupsCsv
 *     summary: Export group governance records as CSV
 *     description: Requires `groups.read` permission. Rate limited.
 *     responses:
 *       200:
 *         description: CSV export of groups
 *         content:
 *           text/csv:
 *             schema: { type: string }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/groups/moderation:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetGroupModerationWorkspace
 *     summary: Get group moderation workspace reports
 *     description: Requires `groups.read` or `reports.read` permission.
 *     responses:
 *       200: { description: Group moderation workspace fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/moderation/{reportId}:
 *   patch:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminUpdateGroupModerationReport
 *     summary: Update a group moderation report
 *     description: Requires `reports.resolve` permission.
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               status: { type: string, enum: [pending, under_review, reviewed, dismissed, action_taken] }
 *               assignedTo: { type: string, nullable: true }
 *               resolutionNote: { type: string, maxLength: 1000 }
 *               actionTaken: { type: string, enum: [none, warning, suspend, ban, group_suspend, content_removed], nullable: true }
 *     responses:
 *       200: { description: Moderation report updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/security:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetAllGroupSecurityEvents
 *     summary: List security events across groups
 *     description: Requires `groups.read` or `security.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Group security events fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/audit:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetAllGroupAuditLogs
 *     summary: List audit logs across groups
 *     description: Requires `groups.read` or `audit.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: action
 *         schema: { type: string }
 *     responses:
 *       200: { description: Group audit history fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/bulk:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminBulkGroupsAction
 *     summary: Bulk suspend, restore, or archive groups
 *     description: Requires `groups.moderate` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [groupIds, action, reason]
 *             properties:
 *               groupIds: { type: array, minItems: 1, maxItems: 50, items: { type: string } }
 *               action: { type: string, enum: [suspend, restore, archive] }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Bulk group operation completed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminListGroups
 *     summary: List groups for admin management
 *     description: Requires `groups.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *     responses:
 *       200: { description: Groups fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetGroupDetails
 *     summary: Get detailed group governance metadata
 *     description: Requires `groups.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     responses:
 *       200: { description: Group details fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminDeleteGroup
 *     summary: Delete a group (recent MFA required)
 *     description: Requires `groups.delete` permission and recent MFA verification.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               confirmName: { type: string, maxLength: 100 }
 *               hardDelete: { type: boolean, default: false }
 *     responses:
 *       200: { description: Group deleted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/security:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetGroupSecurityEvents
 *     summary: Get security events for a specific group
 *     description: Requires `groups.read` or `security.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Group security events fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/audit:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetGroupAuditLogs
 *     summary: Get audit logs for a specific group
 *     description: Requires `groups.read` or `audit.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Group audit history fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/config:
 *   patch:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminUpdateGroupConfig
 *     summary: Update group governance configuration and permissions
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, minLength: 2, maxLength: 50 }
 *               description: { type: string, maxLength: 500 }
 *               groupType: { type: string, enum: [private, public] }
 *               visibility: { type: string, enum: [private, public, hidden] }
 *               whoCanPin: { type: string, enum: [all, admins] }
 *               mentionAllPermission: { type: string, enum: [everyone, admins_only, disabled] }
 *               permissions: { type: object }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: Group configuration updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/restrict:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminRestrictGroup
 *     summary: Apply operational restrictions to a group
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               disableInvites: { type: boolean, default: false }
 *               disableMemberAdd: { type: boolean, default: false }
 *               restrictMetadataEdit: { type: boolean, default: false }
 *               restrictRoleChanges: { type: boolean, default: false }
 *               restrictMessaging: { type: boolean, default: false }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Group restrictions updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/suspend:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminSuspendGroup
 *     summary: Suspend a group
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Group suspended }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/restore:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminRestoreGroup
 *     summary: Restore a suspended or archived group
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Group restored }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/reactivate:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminReactivateGroupAlias
 *     summary: Reactivate a group (alias)
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     responses:
 *       200: { description: Group restored }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/archive:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminArchiveGroup
 *     summary: Archive a group by admin
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Group archived }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/members/{userId}/remove:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminRemoveGroupMember
 *     summary: Remove a member from a group
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Member removed from group }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/members/{userId}/suspend:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminSuspendGroupMember
 *     summary: Suspend a member in a group
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Member suspended from group }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/members/{userId}/restore:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminRestoreGroupMember
 *     summary: Restore a suspended member in a group
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Member restored in group }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/members/{userId}/role:
 *   patch:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminChangeGroupMemberRole
 *     summary: Change a group member's role
 *     description: Requires `groups.moderate` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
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
 *             required: [role]
 *             properties:
 *               role: { type: string, enum: [admin, member] }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Member role updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/groups/{groupId}/transfer-ownership:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminTransferGroupOwnership
 *     summary: Transfer group ownership (Super Admin + recent MFA required)
 *     description: Requires Super Admin role and recent MFA verification.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [newOwnerId, reason]
 *             properties:
 *               newOwnerId: { type: string }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Group ownership transferred }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/moderation/reports:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminListModerationReports
 *     summary: List user moderation reports
 *     description: Requires `reports.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [pending, under_review, reviewed, dismissed, action_taken] }
 *       - in: query
 *         name: reason
 *         schema: { type: string }
 *       - in: query
 *         name: assignedTo
 *         schema: { type: string }
 *       - in: query
 *         name: escalated
 *         schema: { type: string, enum: ["true", "false"] }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *     responses:
 *       200: { description: Moderation reports fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/moderation/reports/{reportId}:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetModerationReportDetails
 *     summary: Get moderation report details (E2EE ciphertext withheld)
 *     description: Requires `reports.read` permission.
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Report details fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   patch:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminResolveModerationReport
 *     summary: Resolve or update a moderation report
 *     description: Requires `reports.resolve` permission (and `users.suspend`/`users.ban` for account enforcement).
 *     parameters:
 *       - in: path
 *         name: reportId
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
 *               status: { type: string, enum: [pending, under_review, reviewed, dismissed, action_taken] }
 *               resolutionNote: { type: string, maxLength: 1000 }
 *               actionTaken: { type: string, enum: [none, warning, suspend, ban, group_suspend, content_removed] }
 *     responses:
 *       200: { description: Moderation report updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *
 * /admin/moderation/reports/{reportId}/assign:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminAssignModerationReport
 *     summary: Assign a moderation report to an admin
 *     description: Requires `reports.assign` permission.
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               assignedTo: { type: string, nullable: true }
 *     responses:
 *       200: { description: Report assignment updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *
 * /admin/moderation/reports/{reportId}/escalate:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminEscalateModerationReport
 *     summary: Escalate a moderation report for senior review
 *     description: Requires `reports.assign` or `reports.resolve` permission.
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Report escalated for senior review }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/moderation/reports/{reportId}/reopen:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminReopenModerationReport
 *     summary: Reopen a finalized moderation report (Super Admin only)
 *     description: Requires Super Admin role.
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Report reopened to Under Review }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/moderation/ai-reports:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminListAiModerationReports
 *     summary: List AI safety moderation reports
 *     description: Requires `reports.read` or `ai.analytics.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [flagged, reviewed, dismissed, action_taken] }
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: severity
 *         schema: { type: string }
 *       - in: query
 *         name: escalated
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *     responses:
 *       200: { description: AI moderation reports fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/moderation/ai-reports/{reportId}:
 *   get:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminGetAiModerationReportDetails
 *     summary: Get AI safety moderation report details
 *     description: Requires `reports.read` or `ai.analytics.read` permission.
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: AI moderation report details fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   patch:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminUpdateAiModerationReport
 *     summary: Review or resolve an AI safety moderation report
 *     description: Requires `reports.resolve` or `ai.quotas.update` permission.
 *     parameters:
 *       - in: path
 *         name: reportId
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
 *               status: { type: string, enum: [flagged, reviewed, dismissed, action_taken] }
 *               note: { type: string, maxLength: 500 }
 *               actionTaken: { type: string, enum: [none, warning, suspend, ban] }
 *     responses:
 *       200: { description: AI moderation report updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/moderation/ai-reports/{reportId}/escalate:
 *   post:
 *     tags: [Admin - Groups & Moderation]
 *     operationId: adminEscalateAiModerationReport
 *     summary: Escalate an AI safety moderation report
 *     description: Requires `reports.resolve` or `ai.quotas.update` permission.
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: AI moderation report escalated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
export {};
