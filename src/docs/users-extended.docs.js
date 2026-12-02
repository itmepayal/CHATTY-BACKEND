/**
 * @openapi
 * components:
 *   schemas:
 *     PublicKeyPayload:
 *       type: object
 *       description: User's public key information for end-to-end encryption.
 *       properties:
 *         publicKey:
 *           type: string
 *           description: Base64-encoded public key
 *         publicKeyUpdatedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *
 * /users/me/public-key:
 *   put:
 *     tags: [Users]
 *     operationId: setMyPublicKey
 *     summary: Upload or replace my public key for E2EE
 *     description: >
 *       Stores the current user's public key used for end-to-end encryption
 *       key exchange. Call this whenever the client generates a new key pair.
 *       Rate limited to 20 changes per minute per user.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [publicKey]
 *             properties:
 *               publicKey:
 *                 $ref: '#/components/schemas/ECPublicJwk'
 *               deviceId:
 *                 type: string
 *                 description: Optional deviceId to register/sync alongside User.publicKey
 *               deviceName:
 *                 type: string
 *               syncDevices:
 *                 type: boolean
 *                 description: Set true when rotating/replacing to sync active DeviceKey entries
 *               replace:
 *                 type: boolean
 *               password:
 *                 type: string
 *     responses:
 *       200:
 *         description: Public key saved
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/PublicKeyPayload'
 *       400:
 *         description: Missing or invalid public key
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       409:
 *         description: Existing key or active device conflict without explicit replacement/sync
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *
 * /users/{id}/profile:
 *   get:
 *     tags: [Users]
 *     operationId: getUserProfile
 *     summary: Get another user's sanitized profile
 *     description: Fetches another user's public profile filtered by authoritative privacy visibility rules (last seen, profile photo, bio, online status).
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     responses:
 *       200:
 *         description: User profile fetched successfully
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
 *                         user:
 *                           type: object
 *                           properties:
 *                             id: { type: string }
 *                             fullName: { type: string }
 *                             username: { type: string }
 *                             avatar: { type: string, nullable: true }
 *                             bio: { type: string }
 *                             lastSeen: { type: string, format: date-time, nullable: true }
 *                             showOnlineStatus: { type: boolean }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *
 * /users/{id}/public-key:
 *   get:
 *     tags: [Users]
 *     operationId: getUserPublicKey
 *     summary: Get another user's public key for E2EE
 *     description: Fetches the stored public key for a given user. Used by the client to encrypt messages or group keys before sending.
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     responses:
 *       200:
 *         description: Public key fetched
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/PublicKeyPayload'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       404:
 *         description: User not found, or user has no public key
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *
 * /users/lock/verify:
 *   post:
 *     tags: [Users]
 *     operationId: verifyLockPin
 *     summary: Verify app/chat lock PIN
 *     description: Verifies the user's 4-digit app or chat lock PIN and returns an unlock token. Rate limited.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [pin]
 *             properties:
 *               pin: { type: string, pattern: "^\\d{4}$", example: "1234" }
 *               chatId: { type: string }
 *               scope: { type: string }
 *     responses:
 *       200: { description: PIN verified successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /users/lock/setup:
 *   post:
 *     tags: [Users]
 *     operationId: setupLockPin
 *     summary: Configure or update app/chat lock PIN
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [pin]
 *             properties:
 *               pin: { type: string, pattern: "^\\d{4}$", example: "1234" }
 *               timeout: { type: string, enum: [immediately, 1m, 5m, 15m, 1h] }
 *     responses:
 *       200: { description: App Lock PIN configured successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/lock/disable:
 *   post:
 *     tags: [Users]
 *     operationId: disableLockPin
 *     summary: Disable app/chat lock
 *     description: Requires either pin, password, or unlockToken (in body or X-Chat-Unlock-Token header).
 *     parameters:
 *       - in: header
 *         name: X-Chat-Unlock-Token
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               pin: { type: string, pattern: "^\\d{4}$" }
 *               password: { type: string }
 *               unlockToken: { type: string }
 *     responses:
 *       200: { description: App Lock disabled }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/me/qr:
 *   get:
 *     tags: [Users]
 *     operationId: getMyQRCode
 *     summary: Generate QR code for current user profile
 *     responses:
 *       200: { description: QR code generated successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/{id}/qr:
 *   get:
 *     tags: [Users]
 *     operationId: getUserQRCodeById
 *     summary: Generate QR code for a specific user profile
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     responses:
 *       200: { description: QR code generated successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /users/resolve-qr:
 *   post:
 *     tags: [Users]
 *     operationId: resolveQRPayload
 *     summary: Resolve a scanned QR payload or profile link to a user
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [payload]
 *             properties:
 *               payload: { type: string, example: "chatty://user/jane_doe" }
 *     responses:
 *       200: { description: QR profile resolved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /users/notifications:
 *   get:
 *     tags: [Users]
 *     operationId: getUserNotificationSettings
 *     summary: Get user notification settings
 *     responses:
 *       200: { description: Notification settings fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   patch:
 *     tags: [Users]
 *     operationId: updateUserNotificationSettings
 *     summary: Update user notification settings
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               masterEnabled: { type: boolean }
 *               soundEnabled: { type: boolean }
 *               soundVolume: { type: integer, minimum: 0, maximum: 100 }
 *               desktopNotifications: { type: boolean }
 *               showPreview: { type: boolean }
 *               previewPrivacy: { type: string, enum: [full, sender_only, hidden] }
 *               inAppNotifications: { type: boolean }
 *               pushNotifications: { type: boolean }
 *               vibrationEnabled: { type: boolean }
 *               ringtone: { type: string }
 *     responses:
 *       200: { description: Notification settings updated successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/blocked:
 *   get:
 *     tags: [Users]
 *     operationId: getBlockedUsers
 *     summary: List blocked users
 *     responses:
 *       200: { description: Blocked users retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/{id}/report:
 *   post:
 *     tags: [Users]
 *     operationId: reportUserFromProfile
 *     summary: Report a user
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, enum: [spam, harassment, inappropriate, impersonation, other] }
 *               details: { type: string, maxLength: 500 }
 *               messageId: { type: string }
 *     responses:
 *       201: { description: Report submitted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /users/starred-messages:
 *   get:
 *     tags: [Users]
 *     operationId: getAllStarredMessages
 *     summary: List all starred direct messages
 *     responses:
 *       200: { description: Starred messages retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/starred-messages/{id}:
 *   get:
 *     tags: [Users]
 *     operationId: getStarredMessagesByChat
 *     summary: List starred messages in a specific conversation
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     responses:
 *       200: { description: Starred messages retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/star-message/{messageId}:
 *   patch:
 *     tags: [Users]
 *     operationId: toggleStarMessage
 *     summary: Star or unstar a direct message
 *     parameters:
 *       - $ref: '#/components/parameters/MessageId'
 *     responses:
 *       200: { description: Star status toggled }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /users/{id}/pin-chat:
 *   patch:
 *     tags: [Users]
 *     operationId: setPinChat
 *     summary: Pin or unpin a direct chat
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [pinned]
 *             properties:
 *               pinned: { type: boolean }
 *     responses:
 *       200: { description: Chat pin status updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/{id}/mute-chat:
 *   patch:
 *     tags: [Users]
 *     operationId: setMuteChat
 *     summary: Mute or unmute a direct chat
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [muted]
 *             properties:
 *               muted: { type: boolean }
 *     responses:
 *       200: { description: Chat mute status updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/me/badges:
 *   get:
 *     tags: [Users]
 *     operationId: getUserMyBadges
 *     summary: Get current user's earned badges
 *     responses:
 *       200: { description: User badges fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/me/achievements:
 *   get:
 *     tags: [Users]
 *     operationId: getUserMyAchievements
 *     summary: Get current user's achievement progress
 *     responses:
 *       200: { description: Achievements fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/{userId}/badges:
 *   get:
 *     tags: [Users]
 *     operationId: getOtherUserBadges
 *     summary: Get earned badges for a user
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User badges fetched }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/me/badges/featured:
 *   patch:
 *     tags: [Users]
 *     operationId: setUserFeaturedBadge
 *     summary: Set or clear current user's featured badge
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               badgeId: { type: string, nullable: true, description: "Badge ID, or 'none'/null to clear" }
 *     responses:
 *       200: { description: Featured badge updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /users/me/badges/visibility:
 *   patch:
 *     tags: [Users]
 *     operationId: updateUserBadgeVisibility
 *     summary: Update current user's badge visibility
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
 */
export {};
