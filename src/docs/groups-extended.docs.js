/**
 * @openapi
 * components:
 *   schemas:
 *     GroupKeyEntry:
 *       type: object
 *       description: A wrapped group encryption key entry for one member.
 *       properties:
 *         userId: { type: string }
 *         encryptedKey: { type: string, description: Base64-encoded wrapped key }
 *     GroupLocationShareRecord:
 *       type: object
 *       description: An active group live location share session.
 *       properties:
 *         _id: { type: string }
 *         sharerId: { type: string }
 *         groupId: { type: string }
 *         status:
 *           type: string
 *           enum: [active, stopped, expired]
 *         expiresAt: { type: string, format: date-time }
 *         lastLocation:
 *           type: object
 *           properties:
 *             lat: { type: number, example: 23.0225 }
 *             lng: { type: number, example: 72.5714 }
 *             accuracy: { type: number, nullable: true }
 *             updatedAt: { type: string, format: date-time }
 *
 * /groups/{id}/archive:
 *   put:
 *     tags: [Groups]
 *     operationId: archiveGroup
 *     summary: Archive a group
 *     description: Archives the group for the current user only. Other members are not affected. Rate limited to 20 changes per minute per user.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     responses:
 *       200:
 *         description: Group archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         groupId: { type: string }
 *                         archived: { type: boolean, example: true }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *   delete:
 *     tags: [Groups]
 *     operationId: unarchiveGroup
 *     summary: Unarchive a group
 *     description: Removes the archived status for the current user only.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     responses:
 *       200:
 *         description: Group unarchived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         groupId: { type: string }
 *                         archived: { type: boolean, example: false }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *
 * /groups/{id}/keys:
 *   get:
 *     tags: [Groups]
 *     operationId: getMyGroupKeys
 *     summary: Get the current user's group encryption keys
 *     description: >
 *       Returns the encrypted group keys stored for the current user across all
 *       key versions. Only members of the group can call this endpoint. Used by
 *       clients implementing E2EE group messaging.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     responses:
 *       200:
 *         description: Group keys fetched
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       additionalProperties: true
 *                       description: Map of key version to encrypted key material for this user
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *   post:
 *     tags: [Groups]
 *     operationId: setGroupKeys
 *     summary: Store group encryption keys for members
 *     description: >
 *       Uploads wrapped encryption keys for one or more group members. Called when
 *       enabling encryption on a group or when new members are added. Members can
 *       only write keys for members who need them. Rate limited to 20 writes per
 *       minute per user.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [keys]
 *             properties:
 *               keys:
 *                 type: array
 *                 items:
 *                   $ref: '#/components/schemas/GroupKeyEntry'
 *                 description: Array of per-member wrapped key entries
 *               version:
 *                 type: integer
 *                 description: Key version number (for key rotation)
 *     responses:
 *       200:
 *         description: Group keys saved (or encryption enabled if this is the first upload)
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         latestVersion: { type: integer }
 *                         stored: { type: integer, description: Number of keys stored }
 *       400:
 *         description: Invalid key entries
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *
 * /groups/{id}/keys/pending:
 *   get:
 *     tags: [Groups]
 *     operationId: getPendingKeyMembers
 *     summary: Get members who are missing group encryption keys
 *     description: >
 *       Returns the list of group members who do not yet have a wrapped key
 *       for the latest key version. Used by admins to discover which members
 *       still need keys distributed to them.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     responses:
 *       200:
 *         description: Pending key members (or note that group is not encrypted)
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         latestVersion:
 *                           type: integer
 *                           nullable: true
 *                         pending:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               userId: { type: string }
 *                               fullName: { type: string }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *
 * /groups/{id}/location:
 *   post:
 *     tags: [Location]
 *     operationId: startGroupShare
 *     summary: Share current location or start live location in a group
 *     description: >
 *       Two modes: **current** (one-time snapshot message) or **live** (session
 *       with auto-expiry). Rate limited to 20 requests per minute per user.
 *       Duplicate clientId protection is applied.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [mode, lat, lng]
 *             properties:
 *               mode:
 *                 type: string
 *                 enum: [current, live]
 *               lat: { type: number, format: double, example: 23.0225 }
 *               lng: { type: number, format: double, example: 72.5714 }
 *               accuracy: { type: number, nullable: true, example: 10.0 }
 *               durationMin:
 *                 type: integer
 *                 enum: [15, 60, 480]
 *                 description: Required for live mode
 *               clientId:
 *                 type: string
 *                 description: Client-generated idempotency key
 *     responses:
 *       201:
 *         description: Location sent (current) or live session started
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 *       200:
 *         description: Location or live share already initiated (duplicate clientId)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *
 * /groups/{id}/location/active:
 *   get:
 *     tags: [Location]
 *     operationId: getActiveGroupShares
 *     summary: Get active live location shares in a group
 *     description: Returns two lists - the current user's active shares in this group (`mine`) and all other active shares visible to this user in the group (`inGroup`), excluding shares from blocked users.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     responses:
 *       200:
 *         description: Active group location shares
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         mine:
 *                           type: array
 *                           items:
 *                             $ref: '#/components/schemas/GroupLocationShareRecord'
 *                         inGroup:
 *                           type: array
 *                           items:
 *                             $ref: '#/components/schemas/GroupLocationShareRecord'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *
 * /groups/{id}/location/{shareId}:
 *   patch:
 *     tags: [Location]
 *     operationId: updateGroupShare
 *     summary: Update live location coordinates for a group share
 *     description: >
 *       Updates the position of an active group live location share. Updates
 *       arriving more frequently than every 2 seconds are silently skipped to
 *       prevent flooding. Emits a `group:location:update` Socket.IO event.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - in: path
 *         name: shareId
 *         required: true
 *         schema: { type: string }
 *         description: MongoDB ObjectId of the active LocationShare
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [lat, lng]
 *             properties:
 *               lat: { type: number, format: double, example: 23.0226 }
 *               lng: { type: number, format: double, example: 72.5715 }
 *               accuracy: { type: number, nullable: true, example: 8.0 }
 *     responses:
 *       200:
 *         description: Location updated (or skipped if too frequent)
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       oneOf:
 *                         - type: object
 *                           properties:
 *                             shareId: { type: string }
 *                             skipped: { type: boolean, example: true }
 *                         - type: object
 *                           properties:
 *                             shareId: { type: string }
 *                             lat: { type: number }
 *                             lng: { type: number }
 *                             accuracy: { type: number }
 *                             updatedAt: { type: string, format: date-time }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *
 * /groups/{id}/location/{shareId}/stop:
 *   post:
 *     tags: [Location]
 *     operationId: stopGroupShare
 *     summary: Stop an active group live location share
 *     description: Stops a group live location session started by the current user. Emits `group:location:ended` to all group members. Rate limited to 20 requests per minute per user.
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - in: path
 *         name: shareId
 *         required: true
 *         schema: { type: string }
 *         description: MongoDB ObjectId of the active LocationShare
 *     responses:
 *       200:
 *         description: Live group location stopped
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         shareId: { type: string }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *
 * /groups/invites/my:
 *   get:
 *     tags: [Groups]
 *     operationId: getMyGroupInvites
 *     summary: Get pending group invitations for current user
 *     responses:
 *       200: { description: Pending group invitations retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /groups/invites/{inviteId}/accept:
 *   post:
 *     tags: [Groups]
 *     operationId: acceptGroupInvite
 *     summary: Accept a group invitation
 *     parameters:
 *       - in: path
 *         name: inviteId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Joined group successfully via invitation }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/invites/{inviteId}/decline:
 *   post:
 *     tags: [Groups]
 *     operationId: declineGroupInvite
 *     summary: Decline a group invitation
 *     parameters:
 *       - in: path
 *         name: inviteId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Group invitation declined }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/invites:
 *   post:
 *     tags: [Groups]
 *     operationId: createGroupInvite
 *     summary: Invite a user to a group
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId]
 *             properties:
 *               userId: { type: string }
 *     responses:
 *       201: { description: Group invitation sent successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/messages/count:
 *   get:
 *     tags: [Groups]
 *     operationId: getGroupMessageCount
 *     summary: Get total visible message count for a group
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     responses:
 *       200: { description: Group message count fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/messages/pinned:
 *   get:
 *     tags: [Groups]
 *     operationId: getPinnedGroupMessages
 *     summary: Get pinned messages in a group
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     responses:
 *       200: { description: Pinned messages fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /groups/{id}/messages/{messageId}/me:
 *   delete:
 *     tags: [Groups]
 *     operationId: deleteGroupMessageForMe
 *     summary: Delete a group message for current user only
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: Message deleted for you }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/messages/{messageId}/pin:
 *   patch:
 *     tags: [Groups]
 *     operationId: togglePinGroupMessage
 *     summary: Pin or unpin a group message
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: Message pin status toggled }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/messages/{messageId}/star:
 *   patch:
 *     tags: [Groups]
 *     operationId: toggleStarGroupMessage
 *     summary: Star or unstar a group message
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: Message star status toggled }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/messages/{messageId}/reactions:
 *   post:
 *     tags: [Groups]
 *     operationId: toggleGroupMessageReaction
 *     summary: Toggle emoji reaction on a group message
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [emoji]
 *             properties:
 *               emoji: { type: string, maxLength: 32 }
 *               allowMultiple: { type: boolean, default: false }
 *     responses:
 *       200: { description: Reaction updated or removed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   get:
 *     tags: [Groups]
 *     operationId: getGroupMessageReactionDetails
 *     summary: Get detailed reaction summary for a group message
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: Reaction details retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /groups/{id}/messages/{messageId}/thread:
 *   get:
 *     tags: [Groups]
 *     operationId: getGroupMessageThread
 *     summary: Get thread replies for a group message
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Thread retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: [Groups]
 *     operationId: sendGroupMessageThreadReply
 *     summary: Send a reply inside a group message thread
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               text: { type: string }
 *               clientId: { type: string }
 *               e2ee: { type: boolean }
 *               encrypted: { type: boolean }
 *               iv: { type: string }
 *               keyVersion: { type: integer }
 *     responses:
 *       201: { description: Thread reply sent }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /groups/{id}/polls:
 *   post:
 *     tags: [Groups]
 *     operationId: createGroupPoll
 *     summary: Create a poll in a group
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [question, options]
 *             properties:
 *               question: { type: string, maxLength: 500 }
 *               options: { type: array, minItems: 2, maxItems: 10, items: { type: string } }
 *               isAnonymous: { type: boolean, default: false }
 *               allowMultipleAnswers: { type: boolean, default: false }
 *               canChangeVote: { type: boolean, default: true }
 *               expiresAt: { type: string, format: date-time, nullable: true }
 *     responses:
 *       201: { description: Poll created successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /groups/{id}/messages/{messageId}/poll/vote:
 *   post:
 *     tags: [Groups]
 *     operationId: castGroupPollVote
 *     summary: Cast or change a vote on a group poll
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               optionIds: { type: array, items: { type: string } }
 *               optionId: { type: string }
 *     responses:
 *       200: { description: Vote cast successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /groups/{id}/messages/{messageId}/poll/close:
 *   post:
 *     tags: [Groups]
 *     operationId: closeGroupPoll
 *     summary: Close an active group poll (creator or group admin)
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: Poll closed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/messages/{messageId}/poll:
 *   get:
 *     tags: [Groups]
 *     operationId: getGroupPollDetails
 *     summary: Get group poll details and voter breakdown
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: Poll details retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/disappearing:
 *   patch:
 *     tags: [Groups]
 *     operationId: setGroupDisappearing
 *     summary: Set disappearing messages timer for a group (admins only)
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [seconds]
 *             properties:
 *               seconds: { type: integer, minimum: 0, example: 86400 }
 *     responses:
 *       200: { description: Group disappearing messages setting updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /groups/{id}/messages/{messageId}/view-once/open:
 *   post:
 *     tags: [Groups]
 *     operationId: markGroupViewOnceOpened
 *     summary: Mark a view-once media message in a group as opened
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: View-once media marked opened }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /groups/{id}/schedule:
 *   post:
 *     tags: [Groups]
 *     operationId: scheduleGroupMessage
 *     summary: Schedule a message to be sent to a group later
 *     parameters:
 *       - $ref: '#/components/parameters/GroupPathId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text, scheduledFor]
 *             properties:
 *               text: { type: string, maxLength: 4000 }
 *               scheduledFor: { type: string, format: date-time }
 *               timezone: { type: string, default: UTC }
 *               encrypted: { type: boolean }
 *               e2ee: { type: boolean }
 *               iv: { type: string }
 *               groupKeyVersion: { type: integer }
 *               clientRequestId: { type: string }
 *     responses:
 *       201: { description: Message scheduled }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 */
export {};
