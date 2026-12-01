/**
 * @openapi
 * /scheduled:
 *   get:
 *     tags: [Scheduled Messages]
 *     operationId: listScheduledMessages
 *     summary: List pending scheduled messages
 *     parameters:
 *       - in: query
 *         name: to
 *         schema: { type: string }
 *         description: Filter by receiver user ID
 *       - in: query
 *         name: groupId
 *         schema: { type: string }
 *         description: Filter by group ID
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [direct, group] }
 *     responses:
 *       200: { description: Scheduled messages list }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   post:
 *     tags: [Scheduled Messages]
 *     operationId: createScheduledMessageRoot
 *     summary: Schedule a direct or group message
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [scheduledFor]
 *             properties:
 *               receiverId: { type: string }
 *               groupId: { type: string }
 *               messageType: { type: string, enum: [direct, group] }
 *               text: { type: string, maxLength: 4000 }
 *               scheduledFor: { type: string, format: date-time }
 *               timezone: { type: string, default: UTC }
 *               encrypted: { type: boolean }
 *               e2ee: { type: boolean }
 *               iv: { type: string }
 *               keyEnvelopes: { type: array, items: { type: object } }
 *               groupKeyVersion: { type: integer }
 *               clientRequestId: { type: string }
 *     responses:
 *       201: { description: Message scheduled }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /scheduled/{scheduleId}:
 *   patch:
 *     tags: [Scheduled Messages]
 *     operationId: updateScheduledRoot
 *     summary: Update a pending scheduled message
 *     parameters:
 *       - in: path
 *         name: scheduleId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               text: { type: string, maxLength: 4000 }
 *               scheduledFor: { type: string, format: date-time }
 *               encrypted: { type: boolean }
 *               e2ee: { type: boolean }
 *               iv: { type: string }
 *     responses:
 *       200: { description: Scheduled message updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: [Scheduled Messages]
 *     operationId: cancelScheduledRoot
 *     summary: Cancel a pending scheduled message
 *     parameters:
 *       - in: path
 *         name: scheduleId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Scheduled message cancelled }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /scheduled/{scheduleId}/send-now:
 *   post:
 *     tags: [Scheduled Messages]
 *     operationId: sendScheduledNowRoot
 *     summary: Immediately send a scheduled message
 *     parameters:
 *       - in: path
 *         name: scheduleId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Scheduled message sent immediately }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /scheduled/{scheduleId}/send:
 *   post:
 *     tags: [Scheduled Messages]
 *     operationId: sendScheduledNowRootAlias
 *     summary: Immediately send a scheduled message (alias)
 *     parameters:
 *       - in: path
 *         name: scheduleId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Scheduled message sent immediately }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /saved-messages:
 *   get:
 *     tags: [Saved Messages]
 *     operationId: getSavedMessages
 *     summary: List saved messages and personal notes
 *     parameters:
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: folder
 *         schema: { type: string }
 *       - in: query
 *         name: tag
 *         schema: { type: string }
 *       - in: query
 *         name: chatType
 *         schema: { type: string, enum: [direct, group, note] }
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *       - in: query
 *         name: isPinned
 *         schema: { type: string, enum: ["true", "false"] }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Saved items fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   post:
 *     tags: [Saved Messages]
 *     operationId: saveMessage
 *     summary: Save a direct or group message
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [messageId]
 *             properties:
 *               messageId: { type: string }
 *               messageModel: { type: string, enum: [Message, GroupMessage], default: Message }
 *               category: { type: string, default: Important }
 *               folder: { type: string, default: General }
 *               tags: { type: array, items: { type: string } }
 *               note: { type: string }
 *     responses:
 *       201: { description: Message saved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /saved-messages/notes:
 *   post:
 *     tags: [Saved Messages]
 *     operationId: createSavedNote
 *     summary: Create a standalone personal note
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [note]
 *             properties:
 *               note: { type: string }
 *               category: { type: string, default: Personal }
 *               folder: { type: string, default: Notes }
 *               tags: { type: array, items: { type: string } }
 *     responses:
 *       201: { description: Note saved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /saved-messages/meta:
 *   get:
 *     tags: [Saved Messages]
 *     operationId: getSavedMeta
 *     summary: Get categories, folders, and tags for saved messages
 *     responses:
 *       200: { description: Saved messages metadata retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /saved-messages/{id}:
 *   patch:
 *     tags: [Saved Messages]
 *     operationId: updateSavedMessage
 *     summary: Update a saved message or note metadata
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               category: { type: string }
 *               folder: { type: string }
 *               tags: { type: array, items: { type: string } }
 *               note: { type: string }
 *               isPinned: { type: boolean }
 *     responses:
 *       200: { description: Saved item updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: [Saved Messages]
 *     operationId: unsaveMessage
 *     summary: Remove a saved message or note
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Saved item removed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
export {};
