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
 *     description: >
 *       Supports `text`, `image` (JPG, PNG, WebP, GIF up to 10MB default), and `video`
 *       (MP4, MOV, M4V, WebM, MKV up to 50MB and 60s duration defaults; configurable via
 *       `STORY_MAX_IMAGE_BYTES`, `STORY_MAX_VIDEO_BYTES`, and `STORY_MAX_VIDEO_DURATION_SECONDS`).
 *       Uploaded media uses multipart field `media` and persists `mediaUrl`, `thumbnailUrl`,
 *       `mediaPublicId`, `mimeType`, `fileSize`, and `duration`.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               media:
 *                 type: string
 *                 format: binary
 *                 description: Binary image or video file (multipart field `media`)
 *               mediaType: { type: string, enum: [text, image, video] }
 *               textContent: { type: string, maxLength: 500 }
 *               caption: { type: string, maxLength: 300 }
 *               textAlignment: { type: string, enum: [left, center, right] }
 *               textSize: { type: string, enum: [sm, md, lg, xl] }
 *               overlays: { type: string, description: "JSON array of text or emoji overlays" }
 *               background: { type: string, description: "JSON object containing type, value, textColor, and font" }
 *               privacy: { type: string, enum: [everyone, contacts, custom, excluded] }
 *               allowedViewers: { type: string, description: "JSON array of user IDs" }
 *               excludedViewers: { type: string, description: "JSON array of user IDs" }
 *               duration: { type: number, minimum: 1, maximum: 60, description: "Duration in seconds (validated server-side)" }
 *           examples:
 *             videoStory:
 *               summary: Video story upload (MP4/MOV)
 *               value:
 *                 mediaType: video
 *                 caption: Weekend sunset clip
 *                 privacy: contacts
 *                 duration: 18
 *             textStory:
 *               summary: Text story
 *               value:
 *                 mediaType: text
 *                 textContent: Hello everyone!
 *                 privacy: everyone
 *     responses:
 *       201:
 *         description: Story created successfully
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               statusCode: 201
 *               message: Story created successfully.
 *               data:
 *                 _id: "665f1c2e9b1e8a0012a4b123"
 *                 mediaType: "video"
 *                 mediaUrl: "https://res.cloudinary.com/demo/video/upload/v1/chatty/stories/videos/sample.mp4"
 *                 thumbnailUrl: "https://res.cloudinary.com/demo/video/upload/w_720,c_limit,so_0/chatty/stories/videos/sample.jpg"
 *                 mediaPublicId: "chatty/stories/videos/sample"
 *                 mimeType: "video/mp4"
 *                 fileSize: 4194304
 *                 duration: 18
 *                 caption: "Weekend sunset clip"
 *                 privacy: "contacts"
 *                 expiresAt: "2026-12-04T05:30:00.000Z"
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       413: { description: Media file exceeds configured image/video size limit }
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
