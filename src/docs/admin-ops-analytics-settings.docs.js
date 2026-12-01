/**
 * @openapi
 * /admin/calls/summary:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminGetCallsSummary
 *     summary: Get call operations summary and WebRTC quality metrics
 *     description: Requires `calls.read` permission.
 *     parameters:
 *       - in: query
 *         name: range
 *         schema: { type: string, enum: [24h, 7d, 30d, 90d], default: 7d }
 *       - in: query
 *         name: startDate
 *         schema: { type: string }
 *       - in: query
 *         name: endDate
 *         schema: { type: string }
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [all, direct, group], default: all }
 *     responses:
 *       200: { description: Call summary retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/calls/live:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminGetLiveCalls
 *     summary: List currently active direct and group calls
 *     description: Requires `calls.read` permission.
 *     responses:
 *       200: { description: Live calls snapshot retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/calls/active:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminGetActiveCallsAlias
 *     summary: List currently active direct and group calls (alias)
 *     description: Requires `calls.read` permission.
 *     responses:
 *       200: { description: Live calls snapshot retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/calls/export:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminExportCallsCsv
 *     summary: Export call history records as CSV
 *     description: Requires `calls.read` permission. Rate limited.
 *     parameters:
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [direct, group], default: direct }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [audio, video] }
 *     responses:
 *       200:
 *         description: CSV export of calls
 *         content:
 *           text/csv:
 *             schema: { type: string }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/calls:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminGetCallsOverview
 *     summary: Get call operations overview and paginated history
 *     description: Requires `calls.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [direct, group], default: direct }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [audio, video] }
 *       - in: query
 *         name: userSearch
 *         schema: { type: string }
 *     responses:
 *       200: { description: Calls overview retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/calls/{id}:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminGetCallDetails
 *     summary: Get details for a specific direct or group call
 *     description: Requires `calls.read` permission.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [direct, group] }
 *     responses:
 *       200: { description: Call details retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/calls/{id}/end:
 *   post:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminEndCall
 *     summary: Force-end an active call (recent MFA required)
 *     description: Requires `calls.terminate` permission and recent MFA verification.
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
 *             required: [reason]
 *             properties:
 *               kind: { type: string, enum: [direct, group] }
 *               reason: { type: string, minLength: 3, maxLength: 300 }
 *     responses:
 *       200: { description: Call terminated by administrator }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/calls/{callId}/terminate:
 *   post:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminTerminateCallAlias
 *     summary: Force-terminate an active call (recent MFA required, alias)
 *     description: Requires `calls.terminate` permission and recent MFA verification.
 *     parameters:
 *       - in: path
 *         name: callId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               kind: { type: string, enum: [direct, group], default: direct }
 *               reason: { type: string, minLength: 3, maxLength: 300 }
 *     responses:
 *       200: { description: Call terminated by administrator }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/stories:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminListStories
 *     summary: List active/expired stories and story telemetry
 *     description: Requires `stories.read` permission. Excludes individual viewer identities.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [active, expired, all], default: active }
 *       - in: query
 *         name: mediaType
 *         schema: { type: string, enum: [image, video, text] }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [createdAt, views, expiresAt], default: createdAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *       - in: query
 *         name: range
 *         schema: { type: string, enum: [24h, 7d, 30d], default: 7d }
 *     responses:
 *       200: { description: Stories telemetry fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/stories/audit-logs:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminListStoryAuditLogs
 *     summary: List story moderation audit logs
 *     description: Requires both `stories.read` and `audit.read` permissions.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Story audit logs fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/stories/{storyId}:
 *   get:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminGetStoryDetails
 *     summary: Get story metadata for moderation
 *     description: Requires `stories.read` permission.
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Story metadata fetched }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: [Admin - Calls & Stories]
 *     operationId: adminDeleteStory
 *     summary: Remove a story by admin moderation
 *     description: Requires `stories.delete` permission.
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string }
 *     responses:
 *       200: { description: Story removed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/ai:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminGetAiOverview
 *     summary: Get AI operations overview, provider status, and usage metrics
 *     description: Requires `ai.analytics.read` or `ai.quotas.read` permission.
 *     parameters:
 *       - in: query
 *         name: month
 *         schema: { type: string }
 *       - in: query
 *         name: range
 *         schema: { type: string }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: AI operations overview fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/users:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminListAiUsersUsage
 *     summary: List user AI usage, quotas, and restrictions
 *     description: Requires `ai.analytics.read` or `ai.quotas.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *     responses:
 *       200: { description: User AI usage and quota governance records fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/users/{userId}:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminGetAiUserDetail
 *     summary: Get AI usage and restriction detail for a specific user
 *     description: Requires `ai.analytics.read` or `ai.quotas.read` permission.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: month
 *         schema: { type: string }
 *     responses:
 *       200: { description: User AI detail fetched }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/logs:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminListAiRequestLogs
 *     summary: List AI request telemetry logs
 *     description: Requires `ai.analytics.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: AI request telemetry logs fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/audit-logs:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminListAiAuditLogs
 *     summary: List AI governance audit logs
 *     description: Requires `ai.analytics.read` or `audit.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: AI governance audit logs fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/quotas/{userId}:
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateAiUserQuota
 *     summary: Update monthly AI quota overrides for a user
 *     description: Requires `ai.quotas.update` permission.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               text: { type: integer, minimum: 0, maximum: 1000000 }
 *               voiceMinutes: { type: integer, minimum: 0, maximum: 100000 }
 *               analysis: { type: integer, minimum: 0, maximum: 1000000 }
 *               month: { type: string, pattern: "^\\d{4}-\\d{2}$" }
 *               reason: { type: string, minLength: 2, maxLength: 300 }
 *     responses:
 *       200: { description: AI quota updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/quotas-defaults:
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateAiQuotaPolicy
 *     summary: Update global default AI quotas and enforcement policy (Super Admin only)
 *     description: Requires Super Admin role.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               defaultAiMonthlyQuota:
 *                 type: object
 *                 properties:
 *                   text: { type: integer }
 *                   voiceMinutes: { type: integer }
 *                   analysis: { type: integer }
 *               enforceUserQuotas: { type: boolean }
 *               quotaWarningThresholds: { type: array, items: { type: integer } }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Global AI quota defaults updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/feature-availability:
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateAiFeatureAvailability
 *     summary: Toggle global AI assistant availability
 *     description: Requires `ai.features.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [aiAssistantEnabled]
 *             properties:
 *               aiAssistantEnabled: { type: boolean }
 *               reason: { type: string }
 *     responses:
 *       200: { description: AI feature availability updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/features/{featureKey}:
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateAiFeaturePolicy
 *     summary: Update governance policy for a specific AI feature
 *     description: Requires `ai.features.manage` permission.
 *     parameters:
 *       - in: path
 *         name: featureKey
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               enabled: { type: boolean }
 *               dailyUserLimit: { type: integer, nullable: true }
 *               allowedRoles: { type: array, items: { type: string } }
 *               disabledReason: { type: string }
 *               reason: { type: string }
 *     responses:
 *       200: { description: AI feature governance policy updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/users/{userId}/restriction:
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateAiUserRestriction
 *     summary: Restrict or unblock AI features for a specific user
 *     description: Requires `ai.features.manage` permission.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               aiDisabled: { type: boolean }
 *               blockedFeatures: { type: array, items: { type: string } }
 *               customDailyCap: { type: integer, nullable: true }
 *               reason: { type: string }
 *     responses:
 *       200: { description: User AI restriction updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/provider/test:
 *   post:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminTestGeminiProvider
 *     summary: Run live connectivity health check against Gemini provider (Super Admin only)
 *     description: Requires Super Admin role.
 *     responses:
 *       200: { description: Gemini provider connectivity check completed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/provider/config:
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateAiProviderConfig
 *     summary: Update Gemini AI provider model configuration (Super Admin only)
 *     description: Requires Super Admin role.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               geminiEnabled: { type: boolean }
 *               primaryModel: { type: string }
 *               fallbackModels: { type: array, items: { type: string }, maxItems: 5 }
 *               reason: { type: string }
 *     responses:
 *       200: { description: AI provider configuration updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/ai/abort-active:
 *   post:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminAbortActiveAi
 *     summary: Emergency abort all in-flight AI requests (Super Admin only)
 *     description: Requires Super Admin role.
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               disableGemini: { type: boolean }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Active in-flight AI requests aborted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminGetNotificationAnalytics
 *     summary: Get notification control center overview and broadcasts
 *     description: Requires `notifications.read` permission.
 *     responses:
 *       200: { description: Notification analytics fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/audiences/preview:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminPreviewNotificationAudience
 *     summary: Preview estimated recipient count for a broadcast target scope
 *     description: Requires `notifications.read` or `notifications.broadcast` permission.
 *     parameters:
 *       - in: query
 *         name: targetScope
 *         schema: { type: string }
 *     responses:
 *       200: { description: Audience preview computed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/deliveries:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminListNotificationDeliveries
 *     summary: List notification delivery logs
 *     description: Requires `notifications.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Notification delivery logs fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/audit-logs:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminListNotificationAuditLogs
 *     summary: List notification governance audit logs
 *     description: Requires `notifications.read` or `audit.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Notification audit logs fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/broadcasts/{broadcastId}:
 *   get:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminGetBroadcastDetails
 *     summary: Get broadcast details and delivery breakdown
 *     description: Requires `notifications.read` permission.
 *     parameters:
 *       - in: path
 *         name: broadcastId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Broadcast details fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateScheduledBroadcast
 *     summary: Update a scheduled broadcast
 *     description: Requires `notifications.broadcast` permission.
 *     parameters:
 *       - in: path
 *         name: broadcastId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string, minLength: 2, maxLength: 120 }
 *               body: { type: string, minLength: 2, maxLength: 600 }
 *               type: { type: string }
 *               priority: { type: string }
 *               scheduledFor: { type: string, format: date-time }
 *               timezone: { type: string, maxLength: 80 }
 *     responses:
 *       200: { description: Scheduled broadcast updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/broadcast:
 *   post:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminBroadcastNotification
 *     summary: Dispatch or schedule a system notification broadcast
 *     description: Requires `notifications.broadcast` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title, body]
 *             properties:
 *               title: { type: string, minLength: 2, maxLength: 120 }
 *               body: { type: string, minLength: 2, maxLength: 600 }
 *               type: { type: string, default: system_announcement }
 *               priority: { type: string, default: high }
 *               targetScope: { type: string, default: all_active }
 *               userIds: { type: array, items: { type: string }, maxItems: 200 }
 *               groupIds: { type: array, items: { type: string }, maxItems: 100 }
 *               scheduledFor: { type: string, format: date-time, nullable: true }
 *               timezone: { type: string }
 *               idempotencyKey: { type: string, nullable: true }
 *     responses:
 *       201: { description: System broadcast created or dispatched }
 *       200: { description: Idempotent replay of broadcast }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/broadcasts/{broadcastId}/cancel:
 *   post:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminCancelBroadcast
 *     summary: Cancel a scheduled broadcast
 *     description: Requires `notifications.broadcast` permission.
 *     parameters:
 *       - in: path
 *         name: broadcastId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, minLength: 2, maxLength: 300 }
 *     responses:
 *       200: { description: Broadcast cancelled }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/broadcasts/{broadcastId}/retry-failed:
 *   post:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminRetryFailedBroadcast
 *     summary: Retry all failed deliveries for a broadcast (Super Admin only)
 *     description: Requires Super Admin role.
 *     parameters:
 *       - in: path
 *         name: broadcastId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Failed deliveries retried }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/deliveries/{logId}/retry:
 *   post:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminRetryDeliveryLog
 *     summary: Retry a single failed delivery log (Super Admin only)
 *     description: Requires Super Admin role.
 *     parameters:
 *       - in: path
 *         name: logId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Delivery retry processed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/notifications/policy:
 *   patch:
 *     tags: [Admin - Notifications & AI]
 *     operationId: adminUpdateNotificationPolicy
 *     summary: Update global notification broadcast policy (Super Admin only)
 *     description: Requires Super Admin role.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               maxBatchRecipients: { type: integer, minimum: 50, maximum: 10000 }
 *               maxRetryAttempts: { type: integer, minimum: 1, maximum: 10 }
 *               allowScheduledBroadcasts: { type: boolean }
 *               criticalBypassQuietHours: { type: boolean }
 *               requireConfirmAboveRecipients: { type: integer, minimum: 1, maximum: 5000 }
 *               reason: { type: string, minLength: 2, maxLength: 300 }
 *     responses:
 *       200: { description: Notification policy updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalytics
 *     summary: Get full platform analytics dashboard data
 *     description: Requires `analytics.read` permission.
 *     parameters:
 *       - in: query
 *         name: range
 *         schema: { type: string }
 *     responses:
 *       200: { description: Platform analytics retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/export:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminExportAnalyticsCsv
 *     summary: Export platform analytics time-series as CSV
 *     description: Requires `analytics.export` permission.
 *     parameters:
 *       - in: query
 *         name: range
 *         schema: { type: string }
 *       - in: query
 *         name: category
 *         schema: { type: string, default: all }
 *     responses:
 *       200:
 *         description: CSV analytics export
 *         content:
 *           text/csv:
 *             schema: { type: string }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/export-report:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminExportAnalyticsReport
 *     summary: Generate executive analytics JSON report
 *     description: Requires `analytics.export` permission.
 *     parameters:
 *       - in: query
 *         name: range
 *         schema: { type: string }
 *     responses:
 *       200: { description: Analytics executive report generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/overview:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsOverview
 *     summary: Get overview KPIs analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (overview) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/users:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsUsers
 *     summary: Get users growth & retention analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (users) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/engagement:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsEngagement
 *     summary: Get engagement analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (engagement) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/messages:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsMessages
 *     summary: Get messaging & E2EE adoption analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (messages) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/groups:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsGroups
 *     summary: Get groups analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (groups) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/calls:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsCalls
 *     summary: Get calling & WebRTC quality analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (calls) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/stories:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsStories
 *     summary: Get stories analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (stories) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/notifications:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsNotifications
 *     summary: Get notifications analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (notifications) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/ai-usage:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsAiUsage
 *     summary: Get AI usage analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (ai-usage) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/security:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsSecurity
 *     summary: Get security & moderation analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (security) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/activity-heatmap:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsActivityHeatmap
 *     summary: Get platform activity heatmap analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (activity-heatmap) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/analytics/retention:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetAnalyticsRetention
 *     summary: Get user cohort retention analytics section
 *     description: Requires `analytics.read` permission.
 *     responses:
 *       200: { description: Platform analytics (retention) retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/audit-logs:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminListAuditLogs
 *     summary: Query immutable admin audit logs
 *     description: Requires `audit.read` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: action
 *         schema: { type: string }
 *       - in: query
 *         name: targetType
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [success, failure, denied] }
 *       - in: query
 *         name: actorId
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: from
 *         schema: { type: string }
 *       - in: query
 *         name: to
 *         schema: { type: string }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest], default: newest }
 *     responses:
 *       200: { description: Admin audit logs fetched }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/audit-logs/export:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminExportAuditLogs
 *     summary: Export admin audit logs as CSV or JSON (with optional PII redaction)
 *     description: Requires `audit.export` permission. Rate limited.
 *     parameters:
 *       - in: query
 *         name: format
 *         schema: { type: string, enum: [csv, json], default: csv }
 *       - in: query
 *         name: redactPii
 *         schema: { type: string, enum: ["true", "false"] }
 *     responses:
 *       200: { description: Audit logs export generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/security:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetSecurityOverview
 *     summary: Get security overview and paginated security events
 *     description: Requires `security.read` or `security.manage` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: severity
 *         schema: { type: string }
 *       - in: query
 *         name: type
 *         schema: { type: string }
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *     responses:
 *       200: { description: Security overview fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/security/summary:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminGetSecuritySummary
 *     summary: Get security posture summary (24h or 7d)
 *     description: Requires `security.read` or `security.manage` permission.
 *     parameters:
 *       - in: query
 *         name: period
 *         schema: { type: string, enum: [24h, 7d], default: 24h }
 *     responses:
 *       200: { description: Security summary fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/security/events:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminListSecurityEvents
 *     summary: List security events with filtering and sorting
 *     description: Requires `security.read` or `security.manage` permission.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - in: query
 *         name: severity
 *         schema: { type: string }
 *       - in: query
 *         name: type
 *         schema: { type: string }
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest, severity, occurrences], default: newest }
 *     responses:
 *       200: { description: Security events fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/security/export:
 *   get:
 *     tags: ["Admin - Analytics, Audit & Security"]
 *     operationId: adminExportSecurityEvents
 *     summary: Export security events as CSV or JSON
 *     description: Requires `security.export` permission. Rate limited.
 *     parameters:
 *       - in: query
 *         name: format
 *         schema: { type: string, enum: [csv, json], default: csv }
 *       - in: query
 *         name: redactPii
 *         schema: { type: string, enum: ["true", "false"] }
 *     responses:
 *       200: { description: Security events exported }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/system/health:
 *   get:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminGetSystemHealth
 *     summary: Get system health snapshot, history, and incidents
 *     description: Requires `system.health.read` permission.
 *     responses:
 *       200: { description: System health report fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/system/health/probe:
 *   post:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminProbeSystemHealth
 *     summary: Trigger a live system health probe (1 request / 10s rate limit)
 *     description: Requires `system.health.read` permission.
 *     responses:
 *       200: { description: Live system health probe completed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /admin/system/health/history:
 *   get:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminGetSystemHealthHistory
 *     summary: Get recent system health probe samples
 *     description: Requires `system.health.read` permission.
 *     responses:
 *       200: { description: System health history fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/system/health/incidents:
 *   get:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminGetSystemHealthIncidents
 *     summary: Get detected system health incidents
 *     description: Requires `system.health.read` permission.
 *     responses:
 *       200: { description: System health incidents fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/email/health:
 *   get:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminGetEmailHealth
 *     summary: Check live email delivery provider health
 *     description: Requires `system.health.read` or `admins.read` permission.
 *     responses:
 *       200: { description: Email delivery health retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/settings:
 *   get:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminGetSystemSettings
 *     summary: Get global platform settings
 *     description: Requires `settings.read` or `settings.update` permission.
 *     responses:
 *       200: { description: System settings fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   put:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminPutSystemSettings
 *     summary: Update global platform settings (recent MFA required)
 *     description: Requires `settings.update` permission and recent MFA verification.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               maintenanceMode: { type: boolean }
 *               maintenanceMessage: { type: string }
 *               maintenanceEndAt: { type: string, format: date-time, nullable: true }
 *               registrationEnabled: { type: boolean }
 *               registrationReopenAt: { type: string, format: date-time, nullable: true }
 *               aiAssistantEnabled: { type: boolean }
 *               storiesEnabled: { type: boolean }
 *               callsEnabled: { type: boolean }
 *               requireAdmin2FA: { type: boolean }
 *               maxGroupSize: { type: integer }
 *               defaultAiMonthlyQuota: { type: object }
 *               configVersion: { type: integer }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: System settings updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   patch:
 *     tags: ["Admin - System, Settings & Content"]
 *     operationId: adminPatchSystemSettings
 *     summary: Partially update global platform settings (recent MFA required)
 *     description: Requires `settings.update` permission and recent MFA verification.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               maintenanceMode: { type: boolean }
 *               maintenanceMessage: { type: string }
 *               maintenanceEndAt: { type: string, format: date-time, nullable: true }
 *               registrationEnabled: { type: boolean }
 *               registrationReopenAt: { type: string, format: date-time, nullable: true }
 *               aiAssistantEnabled: { type: boolean }
 *               storiesEnabled: { type: boolean }
 *               callsEnabled: { type: boolean }
 *               requireAdmin2FA: { type: boolean }
 *               maxGroupSize: { type: integer }
 *               defaultAiMonthlyQuota: { type: object }
 *               configVersion: { type: integer }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: System settings updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
export {};
