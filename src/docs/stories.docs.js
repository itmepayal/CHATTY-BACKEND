/**
 * @openapi
 * /stories/feed:
 *   get:
 *     tags: [Stories]
 *     operationId: getStoryFeed
 *     summary: Get active story feed for current user
 *     description: Requires `storiesEnabled` feature flag.
 *     responses:
 *       200: { description: Story feed fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stories/my:
 *   get:
 *     tags: [Stories]
 *     operationId: getMyStories
 *     summary: Get active stories created by the current user
 *     responses:
 *       200: { description: My stories fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stories/user/{userId}:
 *   get:
 *     tags: [Stories]
 *     operationId: getUserStories
 *     summary: Get active stories for a specific user
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User stories fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /stories:
 *   post:
 *     tags: [Stories]
 *     operationId: createStory
 *     summary: Create a new 24h story (text, image, or video)
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               media: { type: string, format: binary }
 *               mediaType: { type: string, enum: [image, video, text] }
 *               textContent: { type: string }
 *               caption: { type: string }
 *               textAlignment: { type: string }
 *               textSize: { type: string }
 *               overlays: { type: string }
 *               background: { type: string }
 *               privacy: { type: string, enum: [public, contacts, close_friends, custom, exclude] }
 *               allowedViewers: { type: string }
 *               excludedViewers: { type: string }
 *               duration: { type: number }
 *     responses:
 *       201: { description: Story created successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stories/{storyId}/view:
 *   post:
 *     tags: [Stories]
 *     operationId: recordStoryView
 *     summary: Mark a story as viewed
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Story view recorded }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /stories/{storyId}/react:
 *   post:
 *     tags: [Stories]
 *     operationId: reactToStory
 *     summary: React to a story with an emoji
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [emoji]
 *             properties:
 *               emoji: { type: string }
 *     responses:
 *       200: { description: Story reaction recorded }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /stories/{storyId}/reply:
 *   post:
 *     tags: [Stories]
 *     operationId: replyToStory
 *     summary: Reply to a story via direct message
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Story reply sent successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /stories/{storyId}/viewers:
 *   get:
 *     tags: [Stories]
 *     operationId: getStoryViewers
 *     summary: Get viewers list for a story (owner only)
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema: { type: string }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Story viewers fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /stories/{storyId}:
 *   delete:
 *     tags: [Stories]
 *     operationId: deleteStory
 *     summary: Delete a story (owner only)
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Story deleted successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
export {};
