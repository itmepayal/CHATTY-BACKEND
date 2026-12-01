/**
 * @openapi
 * /landing/public:
 *   get:
 *     tags: [Landing Page]
 *     operationId: getPublicLanding
 *     summary: Read published landing page content
 *     security: []
 *     responses:
 *       200:
 *         description: Published snapshot only; drafts are never returned
 *
 * /landing/admin:
 *   get:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: getAdminLanding
 *     summary: Read landing page draft and published snapshot
 *     description: Requires active admin account and `landing.content.read` permission.
 *     responses:
 *       200: { description: CMS content }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Requires landing.content.read }
 *
 * /landing/admin/draft:
 *   put:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: putLandingDraft
 *     summary: Validate and save a private landing draft
 *     description: Requires active admin account and `landing.content.update` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       200: { description: Draft saved }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Requires landing.content.update }
 *
 * /landing/admin/publish:
 *   post:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: publishLandingContent
 *     summary: Publish the current draft (recent MFA required)
 *     description: Requires active admin account, `landing.content.publish` permission, and recent MFA verification.
 *     responses:
 *       200: { description: Published snapshot updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Requires landing.content.publish and recent MFA }
 *
 * /landing/admin/unpublish:
 *   post:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: unpublishLandingContent
 *     summary: Remove the public snapshot (recent MFA required)
 *     description: Requires active admin account, `landing.content.publish` permission, and recent MFA verification.
 *     responses:
 *       200: { description: Published content removed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Requires landing.content.publish and recent MFA }
 */
export {};
