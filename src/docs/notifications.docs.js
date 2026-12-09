/**
 * @openapi
 * /notifications:
 *   get:
 *     tags: [Notifications]
 *     operationId: getNotifications
 *     summary: Get user's notifications
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: unreadOnly
 *         schema: { type: string, enum: ["true", "false"] }
 *     responses:
 *       200: { description: Notifications retrieved successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /notifications/unread-count:
 *   get:
 *     tags: [Notifications]
 *     operationId: getNotificationUnreadCount
 *     summary: Get unread notification count
 *     responses:
 *       200: { description: Unread count retrieved successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /notifications/read-all:
 *   patch:
 *     tags: [Notifications]
 *     operationId: markAllNotificationsAsRead
 *     summary: Mark all notifications (or by category) as read
 *     parameters:
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               category: { type: string }
 *     responses:
 *       200: { description: All notifications marked as read }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /notifications/{id}/read:
 *   patch:
 *     tags: [Notifications]
 *     operationId: markNotificationAsRead
 *     summary: Mark a notification as read
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Notification marked as read }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /notifications/{id}/unread:
 *   patch:
 *     tags: [Notifications]
 *     operationId: markNotificationAsUnread
 *     summary: Mark a notification as unread
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Notification marked as unread }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /notifications/clear-all:
 *   delete:
 *     tags: [Notifications]
 *     operationId: clearAllNotifications
 *     summary: Clear all notifications (optionally filtered by category)
 *     parameters:
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *     responses:
 *       200: { description: Notifications cleared successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /notifications/clear-read:
 *   delete:
 *     tags: [Notifications]
 *     operationId: clearReadNotifications
 *     summary: Clear read notifications (optionally filtered by category)
 *     parameters:
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *     responses:
 *       200: { description: Read notifications cleared successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /notifications/{id}:
 *   delete:
 *     tags: [Notifications]
 *     operationId: deleteNotification
 *     summary: Delete a single notification
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Notification deleted successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /settings:
 *   get:
 *     tags: [Settings]
 *     operationId: getSettingsRootNotificationSettings
 *     summary: Get core notification settings and preferences
 *     responses:
 *       200: { description: Notification settings fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   patch:
 *     tags: [Settings]
 *     operationId: updateSettingsRootNotificationSettings
 *     summary: Update core notification settings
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
 * /settings/notifications:
 *   get:
 *     tags: [Settings]
 *     operationId: getSettingsNotifications
 *     summary: Get notification settings and preferences
 *     responses:
 *       200: { description: Notification settings fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   patch:
 *     tags: [Settings]
 *     operationId: updateSettingsNotifications
 *     summary: Update core notification settings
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
 * /settings/notifications/preferences:
 *   get:
 *     tags: [Settings]
 *     operationId: getNotificationPreferences
 *     summary: Get extended notification category & DND preferences
 *     responses:
 *       200: { description: Notification preferences fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   patch:
 *     tags: [Settings]
 *     operationId: updateNotificationPreferences
 *     summary: Update extended notification category & DND preferences
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               masterEnabled: { type: boolean }
 *               messagesPersonal: { type: boolean }
 *               messagesGroup: { type: boolean }
 *               messageReplies: { type: boolean }
 *               messageMentions: { type: boolean }
 *               messageReactions: { type: boolean }
 *               mediaNotifications: { type: boolean }
 *               callsVoice: { type: boolean }
 *               callsVideo: { type: boolean }
 *               callsMissed: { type: boolean }
 *               callsGroup: { type: boolean }
 *               contactRequests: { type: boolean }
 *               contactAcceptance: { type: boolean }
 *               groupInvitations: { type: boolean }
 *               groupMembershipEvents: { type: boolean }
 *               storiesReplies: { type: boolean }
 *               storiesReactions: { type: boolean }
 *               storiesMentions: { type: boolean }
 *               storiesFavorites: { type: boolean }
 *               securityNewDevice: { type: boolean }
 *               securityDeviceLinking: { type: boolean }
 *               securityCredentialChanges: { type: boolean }
 *               securityE2EEAlerts: { type: boolean }
 *               systemAnnouncements: { type: boolean }
 *               systemMaintenance: { type: boolean }
 *               systemAlerts: { type: boolean }
 *               quietHoursEnabled: { type: boolean }
 *               quietHoursStart: { type: string }
 *               quietHoursEnd: { type: string }
 *               quietHoursDays: { type: array, items: { type: string } }
 *               quietHoursTimezone: { type: string }
 *               dndEnabled: { type: boolean }
 *               dndUntil: { type: string, format: date-time, nullable: true }
 *     responses:
 *       200: { description: Notification preferences updated successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /settings/notifications/mute:
 *   post:
 *     tags: [Settings]
 *     operationId: muteNotificationChat
 *     summary: Mute notifications for a direct chat or group
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [targetId, type]
 *             properties:
 *               targetId: { type: string }
 *               type: { type: string, enum: [direct, group] }
 *     responses:
 *       200: { description: Chat notifications muted successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   delete:
 *     tags: [Settings]
 *     operationId: unmuteNotificationChat
 *     summary: Unmute notifications for a direct chat or group
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [targetId, type]
 *             properties:
 *               targetId: { type: string }
 *               type: { type: string, enum: [direct, group] }
 *     responses:
 *       200: { description: Chat notifications unmuted successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /settings/notifications/push-subscription:
 *   post:
 *     tags: [Settings]
 *     operationId: savePushSubscription
 *     summary: Register a browser Web Push subscription
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [endpoint, keys]
 *             properties:
 *               endpoint: { type: string, format: uri }
 *               keys:
 *                 type: object
 *                 required: [p256dh, auth]
 *                 properties:
 *                   p256dh: { type: string }
 *                   auth: { type: string }
 *               userAgent: { type: string }
 *     responses:
 *       200: { description: Push subscription saved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   delete:
 *     tags: [Settings]
 *     operationId: removePushSubscription
 *     summary: Unregister a Web Push subscription
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [endpoint]
 *             properties:
 *               endpoint: { type: string, format: uri }
 *     responses:
 *       200: { description: Push subscription removed successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /notifications/push/vapid-public-key:
 *   get:
 *     tags: [Notifications]
 *     operationId: getPushVapidPublicKey
 *     summary: Get server VAPID public key and push provider status
 *     responses:
 *       200: { description: Push configuration retrieved }
 *
 * /notifications/mark-read-batch:
 *   patch:
 *     tags: [Notifications]
 *     operationId: bulkMarkNotificationsRead
 *     summary: Mark multiple selected notifications as read
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids]
 *             properties:
 *               ids: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Selected notifications marked as read }
 *
 * /notifications/bulk-delete:
 *   delete:
 *     tags: [Notifications]
 *     operationId: bulkDeleteNotifications
 *     summary: Delete multiple selected notifications
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids]
 *             properties:
 *               ids: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Selected notifications deleted }
 *
 * /notifications/{id}/opened:
 *   post:
 *     tags: [Notifications]
 *     operationId: markNotificationOpened
 *     summary: Record notification click/open analytics and mark as read
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Notification open recorded }
 *
 * /settings/notifications/push-endpoint:
 *   get:
 *     tags: [Settings]
 *     operationId: getPushEndpoints
 *     summary: List registered FCM and Web Push endpoints for the authenticated user
 *     responses:
 *       200: { description: Push endpoints fetched successfully }
 *   post:
 *     tags: [Settings]
 *     operationId: savePushEndpoint
 *     summary: Register or refresh a device push endpoint (FCM or Web Push)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               provider: { type: string, enum: [fcm, web_push] }
 *               platform: { type: string, enum: [android, ios, web, mobile_browser] }
 *               deviceId: { type: string }
 *               token: { type: string }
 *               subscription:
 *                 type: object
 *                 properties:
 *                   endpoint: { type: string }
 *                   keys: { type: object }
 *     responses:
 *       200: { description: Push endpoint registered successfully }
 *   delete:
 *     tags: [Settings]
 *     operationId: removePushEndpoint
 *     summary: Unregister a push endpoint by deviceId, token, or endpoint URL
 *     responses:
 *       200: { description: Push endpoint removed successfully }
 */
export {};
