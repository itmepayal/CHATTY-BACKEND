/**
 * @openapi
 * components:
 *   schemas:
 *     CallRecord:
 *       type: object
 *       description: A 1-to-1 call history record.
 *       properties:
 *         id: { type: string, example: 665f1c2e9b1e8a0012a4b123 }
 *         direction:
 *           type: string
 *           enum: [incoming, outgoing]
 *           example: outgoing
 *         type:
 *           type: string
 *           enum: [audio, video]
 *           example: video
 *         status:
 *           type: string
 *           enum: [missed, rejected, cancelled, completed, failed]
 *           example: completed
 *         duration:
 *           type: number
 *           nullable: true
 *           description: Call duration in seconds
 *           example: 145
 *         startedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         answeredAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         endedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         user:
 *           type: object
 *           description: The other party in the call
 *           properties:
 *             id: { type: string }
 *             fullName: { type: string, example: Jane Doe }
 *             avatar: { type: string, example: "https://res.cloudinary.com/.../avatar.jpg" }
 *
 * /calls/history:
 *   get:
 *     tags: [Calls]
 *     operationId: getCallHistory
 *     summary: Get 1-to-1 call history
 *     description: >
 *       Returns the authenticated user's 1-to-1 call log (both incoming and
 *       outgoing), sorted by most recent first. The other party is populated
 *       with their name and avatar.
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 50
 *         description: Maximum number of records to return (capped at 100)
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *         description: Page number for pagination
 *     responses:
 *       200:
 *         description: Call history fetched successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/CallRecord'
 *             example:
 *               statusCode: 200
 *               success: true
 *               message: Call history fetched successfully.
 *               data:
 *                 - id: 665f1c2e9b1e8a0012a4b999
 *                   direction: outgoing
 *                   type: video
 *                   status: completed
 *                   duration: 145
 *                   startedAt: "2026-10-29T10:00:00.000Z"
 *                   answeredAt: "2026-10-29T10:00:05.000Z"
 *                   endedAt: "2026-10-29T10:02:30.000Z"
 *                   user:
 *                     id: 665f1c2e9b1e8a0012a4b123
 *                     fullName: Jane Doe
 *                     avatar: "https://res.cloudinary.com/.../avatar.jpg"
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *   delete:
 *     tags: [Calls]
 *     operationId: clearCallHistory
 *     summary: Clear all call history for the current user
 *     responses:
 *       200: { description: Call history cleared successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /calls/history/bulk-delete:
 *   post:
 *     tags: [Calls]
 *     operationId: bulkDeleteCallHistoryPost
 *     summary: Bulk delete call history records
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [callIds]
 *             properties:
 *               callIds:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 100
 *                 items: { type: string }
 *     responses:
 *       200: { description: Selected call history entries deleted successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /calls/history/bulk:
 *   delete:
 *     tags: [Calls]
 *     operationId: bulkDeleteCallHistory
 *     summary: Bulk delete call history records (DELETE alias)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [callIds]
 *             properties:
 *               callIds:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 100
 *                 items: { type: string }
 *     responses:
 *       200: { description: Selected call history entries deleted successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /calls/history/clear:
 *   delete:
 *     tags: [Calls]
 *     operationId: clearCallHistoryAlias
 *     summary: Clear all call history for the current user
 *     responses:
 *       200: { description: Call history cleared successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /calls/history/{callId}:
 *   delete:
 *     tags: [Calls]
 *     operationId: deleteCallHistoryItem
 *     summary: Delete a single call history entry
 *     parameters:
 *       - in: path
 *         name: callId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Call history entry deleted successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /calls/{callId}:
 *   delete:
 *     tags: [Calls]
 *     operationId: deleteCallHistoryItemAlias
 *     summary: Delete a single call history entry (short path alias)
 *     parameters:
 *       - in: path
 *         name: callId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Call history entry deleted successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /calls/ice-servers:
 *   get:
 *     tags: [Calls]
 *     operationId: getIceServers
 *     summary: Fetch WebRTC ICE/TURN server configuration
 *     responses:
 *       200: { description: ICE servers fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /calls/{callId}/telemetry:
 *   post:
 *     tags: [Calls]
 *     operationId: submitCallQualityTelemetry
 *     summary: Submit WebRTC call quality telemetry
 *     parameters:
 *       - in: path
 *         name: callId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *             properties:
 *               kind: { type: string, enum: [direct, group], default: direct }
 *     responses:
 *       200: { description: Call quality telemetry recorded }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /calls/mark-seen:
 *   patch:
 *     tags: [Calls]
 *     operationId: markMissedCallsSeen
 *     summary: Mark missed calls as seen
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               callerId: { type: string }
 *               callIds: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Missed calls marked as seen successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /calls/missed/seen:
 *   patch:
 *     tags: [Calls]
 *     operationId: markMissedCallsSeenAlias
 *     summary: Mark missed calls as seen (alias)
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               callerId: { type: string }
 *               callIds: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Missed calls marked as seen successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /calls/translate:
 *   post:
 *     tags: [Calls]
 *     operationId: translateCallCaption
 *     summary: Translate live call caption text
 *     description: Requires callsEnabled and aiAssistantEnabled feature flags.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *               sourceLang: { type: string }
 *               targetLang: { type: string }
 *     responses:
 *       200: { description: Caption translated successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
export {};
