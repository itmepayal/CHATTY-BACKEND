/**
 * @openapi
 * /badges:
 *   get:
 *     tags: [Badges]
 *     operationId: getBadgesCatalog
 *     summary: Get active badges catalog
 *     responses:
 *       200: { description: Badges catalog fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/catalog:
 *   get:
 *     tags: [Badges]
 *     operationId: getBadgesCatalogAlias
 *     summary: Get active badges catalog (alias)
 *     responses:
 *       200: { description: Badges catalog fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/my:
 *   get:
 *     tags: [Badges]
 *     operationId: getMyBadges
 *     summary: Get current user's earned badges
 *     responses:
 *       200: { description: User badges fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/my/badges:
 *   get:
 *     tags: [Badges]
 *     operationId: getMyBadgesAlias
 *     summary: Get current user's earned badges (alias)
 *     responses:
 *       200: { description: User badges fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/achievements:
 *   get:
 *     tags: [Badges]
 *     operationId: getMyAchievements
 *     summary: Get current user's achievement progress
 *     responses:
 *       200: { description: Achievements fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/my/achievements:
 *   get:
 *     tags: [Badges]
 *     operationId: getMyAchievementsAlias
 *     summary: Get current user's achievement progress (alias)
 *     responses:
 *       200: { description: Achievements fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/user/{userId}:
 *   get:
 *     tags: [Badges]
 *     operationId: getUserBadges
 *     summary: Get earned badges for a user
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User badges fetched. data.visibility is "visible" or "hidden"; hidden responses contain no badge metadata. }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/featured:
 *   patch:
 *     tags: [Badges]
 *     operationId: setFeaturedBadgePatch
 *     summary: Set or clear featured badge
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               badgeId: { type: string, nullable: true }
 *     responses:
 *       200: { description: Featured badge updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   put:
 *     tags: [Badges]
 *     operationId: setFeaturedBadgePut
 *     summary: Set or clear featured badge (PUT alias)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               badgeId: { type: string, nullable: true }
 *     responses:
 *       200: { description: Featured badge updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/featured/{badgeId}:
 *   post:
 *     tags: [Badges]
 *     operationId: setFeaturedBadgeByParamPost
 *     summary: Set featured badge by path ID (use "none" to clear)
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Featured badge updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   put:
 *     tags: [Badges]
 *     operationId: setFeaturedBadgeByParamPut
 *     summary: Set featured badge by path ID (PUT alias)
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Featured badge updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/visibility:
 *   patch:
 *     tags: [Badges]
 *     operationId: updateBadgeVisibilityPatch
 *     summary: Update badge visibility setting
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [visibility]
 *             properties:
 *               visibility: { type: string, enum: [public, contacts, private] }
 *     responses:
 *       200: { description: Badge visibility updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   put:
 *     tags: [Badges]
 *     operationId: updateBadgeVisibilityPut
 *     summary: Update badge visibility setting (PUT alias)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [visibility]
 *             properties:
 *               visibility: { type: string, enum: [public, contacts, private] }
 *     responses:
 *       200: { description: Badge visibility updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /badges/{badgeId}:
 *   get:
 *     tags: [Badges]
 *     operationId: getBadgeDetails
 *     summary: Get single active badge details by ID or slug
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Badge details fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /badges/admin/overview:
 *   get:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminGetBadgeOverview
 *     summary: Get badge governance overview (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     responses:
 *       200: { description: Badge overview retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/badges:
 *   get:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminListBadges
 *     summary: List all badges for admin management
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *     responses:
 *       200: { description: Admin badge list retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminCreateBadge
 *     summary: Create a new badge (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, slug, description]
 *             properties:
 *               name: { type: string, minLength: 2, maxLength: 100 }
 *               slug: { type: string, minLength: 3, maxLength: 64 }
 *               description: { type: string, minLength: 5, maxLength: 500 }
 *               icon: { type: string, default: Award }
 *               imageUrl: { type: string }
 *               imagePublicId: { type: string, nullable: true }
 *               category: { type: string }
 *               rarity: { type: string }
 *               status: { type: string, enum: [draft, active, disabled] }
 *               visibility: { type: string }
 *               isSecret: { type: boolean }
 *               autoAwardEnabled: { type: boolean }
 *               allowManualAward: { type: boolean, default: true }
 *               isTemporary: { type: boolean, default: false }
 *               durationDays: { type: integer, minimum: 1, maximum: 3650, nullable: true }
 *               color: { type: string }
 *               order: { type: integer, default: 0 }
 *               criteria: { type: object }
 *               rewards: { type: object }
 *     responses:
 *       201: { description: Badge created successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/create:
 *   post:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminCreateBadgeAlias
 *     summary: Create a new badge (Admin alias)
 *     description: Requires active admin account and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, slug, description]
 *             additionalProperties: true
 *     responses:
 *       201: { description: Badge created successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/badges/{badgeId}:
 *   get:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminGetBadgeDetail
 *     summary: Get badge detail for admin
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Badge detail retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   patch:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminUpdateBadge
 *     summary: Update badge properties (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               description: { type: string }
 *               icon: { type: string }
 *               imageUrl: { type: string }
 *               category: { type: string }
 *               rarity: { type: string }
 *               visibility: { type: string }
 *               color: { type: string }
 *               order: { type: integer }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Badge updated successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   delete:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminDeleteBadge
 *     summary: Permanently delete a badge (Super Admin only)
 *     description: Requires Super Admin role and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [confirmName, reason]
 *             properties:
 *               confirmName: { type: string }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Badge safely deleted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/badges/{badgeId}/recipients:
 *   get:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminGetBadgeRecipients
 *     summary: List recipients of a specific badge (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Badge recipients retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/upload-artwork:
 *   post:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminUploadBadgeArtwork
 *     summary: Upload badge artwork image (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [artwork]
 *             properties:
 *               artwork: { type: string, format: binary }
 *     responses:
 *       200: { description: Badge artwork uploaded successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/badges/{badgeId}/status:
 *   patch:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminUpdateBadgeStatus
 *     summary: Update badge lifecycle status (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status, reason]
 *             properties:
 *               status: { type: string }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Badge status updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/badges/{badgeId}/eligibility:
 *   patch:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminUpdateBadgeEligibility
 *     summary: Update badge eligibility criteria and rewards (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: badgeId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [criteria]
 *             properties:
 *               criteria: { type: object }
 *               autoAwardEnabled: { type: boolean }
 *               allowManualAward: { type: boolean }
 *               rewards: { type: object }
 *               isTemporary: { type: boolean }
 *               durationDays: { type: integer, nullable: true }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Badge eligibility configuration updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/badges/bulk:
 *   post:
 *     tags: ["Admin - Badges: Catalog"]
 *     operationId: adminBulkBadgeAction
 *     summary: Perform bulk activate/disable/archive/restore on badges (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [badgeIds, action, reason]
 *             properties:
 *               badgeIds: { type: array, minItems: 1, maxItems: 50, items: { type: string } }
 *               action: { type: string, enum: [activate, disable, archive, restore] }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Bulk badge action processed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/users/search:
 *   get:
 *     tags: ["Admin - Badges: Users"]
 *     operationId: adminSearchBadgeUsers
 *     summary: Search users for badge assignment (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *       - in: query
 *         name: limit
 *         schema: { type: integer }
 *     responses:
 *       200: { description: Matching users returned }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/users/{userId}/badges:
 *   get:
 *     tags: ["Admin - Badges: Users"]
 *     operationId: adminGetUserBadgeProfile
 *     summary: Get user's badge profile for admin review
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User badge profile retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/awards:
 *   get:
 *     tags: ["Admin - Badges: Awards"]
 *     operationId: adminListBadgeAwards
 *     summary: List badge awards (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Badge awards retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/award:
 *   post:
 *     tags: ["Admin - Badges: Awards"]
 *     operationId: adminAwardBadge
 *     summary: Manually award a badge to a user (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId]
 *             properties:
 *               userId: { type: string }
 *               badgeId: { type: string }
 *               badgeSlug: { type: string }
 *               reason: { type: string }
 *               note: { type: string }
 *     responses:
 *       200: { description: Badge awarded successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/revoke:
 *   post:
 *     tags: ["Admin - Badges: Awards"]
 *     operationId: adminRevokeBadge
 *     summary: Revoke a badge from a user (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId, reason]
 *             properties:
 *               userId: { type: string }
 *               badgeId: { type: string }
 *               badgeSlug: { type: string }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               note: { type: string }
 *     responses:
 *       200: { description: Badge revoked successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/awards/{userBadgeId}/restore:
 *   post:
 *     tags: ["Admin - Badges: Awards"]
 *     operationId: adminRestoreBadgeAward
 *     summary: Restore a revoked badge award (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     parameters:
 *       - in: path
 *         name: userBadgeId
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
 *               note: { type: string }
 *     responses:
 *       200: { description: Revoked badge award restored successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/restore-award:
 *   post:
 *     tags: ["Admin - Badges: Awards"]
 *     operationId: adminRestoreBadgeAwardAlias
 *     summary: Restore a revoked badge award (Admin alias)
 *     description: Requires active admin account and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               userBadgeId: { type: string }
 *               userId: { type: string }
 *               badgeId: { type: string }
 *               badgeSlug: { type: string }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               note: { type: string }
 *     responses:
 *       200: { description: Revoked badge award restored successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/automation:
 *   get:
 *     tags: ["Admin - Badges: Automation"]
 *     operationId: adminGetBadgeAutomation
 *     summary: Get badge auto-award automation rules and config (Admin)
 *     description: Requires active admin account and `badges.manage` permission.
 *     responses:
 *       200: { description: Automation config retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   patch:
 *     tags: ["Admin - Badges: Automation"]
 *     operationId: adminUpdateBadgeAutomation
 *     summary: Update badge auto-award automation config (Super Admin only)
 *     description: Requires Super Admin role and `badges.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               globalEnabled: { type: boolean }
 *               toggleRule:
 *                 type: object
 *                 properties:
 *                   criteriaType: { type: string }
 *                   enabled: { type: boolean }
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *     responses:
 *       200: { description: Badge automation configuration updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /badges/admin/audit-logs:
 *   get:
 *     tags: ["Admin - Badges: Audit"]
 *     operationId: adminGetBadgeAuditLogs
 *     summary: Get badge governance audit logs (Admin)
 *     description: Requires active admin account and `badges.manage` or `audit.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Badge audit logs retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
export {};
