/**
 * @openapi
 * tags:
 *   - name: Landing Page
 *     description: Public published landing content and protected CMS operations
 * /landing/public:
 *   get:
 *     tags: [Landing Page]
 *     summary: Read published landing page content
 *     security: []
 *     responses:
 *       200:
 *         description: Published snapshot only; drafts are never returned
 * /landing/admin:
 *   get:
 *     tags: [Landing Page]
 *     summary: Read landing page draft and published snapshot
 *     responses:
 *       200: { description: CMS content }
 *       403: { description: Requires landing.content.read }
 * /landing/admin/draft:
 *   put:
 *     tags: [Landing Page]
 *     summary: Validate and save a private landing draft
 *     responses:
 *       200: { description: Draft saved }
 *       403: { description: Requires landing.content.update }
 * /landing/admin/publish:
 *   post:
 *     tags: [Landing Page]
 *     summary: Publish the current draft (recent MFA required)
 *     responses:
 *       200: { description: Published snapshot updated }
 *       403: { description: Requires landing.content.publish and recent MFA }
 * /landing/admin/unpublish:
 *   post:
 *     tags: [Landing Page]
 *     summary: Remove the public snapshot (recent MFA required)
 *     responses:
 *       200: { description: Published content removed }
 */
