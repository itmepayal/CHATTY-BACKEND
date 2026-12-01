/**
 * @openapi
 * /gifts:
 *   get:
 *     tags: [Gifts]
 *     operationId: getGiftCatalog
 *     summary: Browse virtual gifts catalog
 *     security: []
 *     parameters:
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: sort
 *         schema: { type: string }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Catalog fetched successfully }
 *
 * /gifts/categories:
 *   get:
 *     tags: [Gifts]
 *     operationId: getGiftCategories
 *     summary: Get gift categories with active gift counts
 *     security: []
 *     responses:
 *       200: { description: Gift categories fetched successfully }
 *
 * /gifts/featured:
 *   get:
 *     tags: [Gifts]
 *     operationId: getFeaturedGifts
 *     summary: Get curated featured, trending, and limited-edition gifts
 *     security: []
 *     responses:
 *       200: { description: Featured gifts fetched successfully }
 *
 * /gifts/collection/{userId}:
 *   get:
 *     tags: [Gifts]
 *     operationId: getUserGiftCollection
 *     summary: Get public gift collection showcase for a user
 *     security: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User gift collection fetched }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /gifts/wallet/me:
 *   get:
 *     tags: [Gifts]
 *     operationId: getMyGiftWallet
 *     summary: Get current user's coin wallet and daily bonus status
 *     responses:
 *       200: { description: Wallet retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /gifts/wallet/claim-daily-bonus:
 *   post:
 *     tags: [Gifts]
 *     operationId: claimDailyGiftBonus
 *     summary: Claim free daily login bonus coins
 *     responses:
 *       200: { description: Daily bonus claimed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /gifts/wallet/transactions:
 *   get:
 *     tags: [Gifts]
 *     operationId: getGiftWalletTransactions
 *     summary: Get coin wallet transaction history
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Transactions fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /gifts/send:
 *   post:
 *     tags: [Gifts]
 *     operationId: sendGift
 *     summary: Send a virtual gift to a user or group
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               recipientId: { type: string }
 *               groupId: { type: string }
 *               giftId: { type: string }
 *               giftSlug: { type: string }
 *               personalMessage: { type: string }
 *               note: { type: string }
 *               idempotencyKey: { type: string }
 *               chatType: { type: string, enum: [direct, group] }
 *               parentMessageId: { type: string }
 *     responses:
 *       201: { description: Gift sent successfully }
 *       200: { description: Idempotent replay of previously sent gift }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /gifts/history/sent:
 *   get:
 *     tags: [Gifts]
 *     operationId: getSentGiftsHistory
 *     summary: Get gifts sent by the current user
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Sent gifts history fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /gifts/history/received:
 *   get:
 *     tags: [Gifts]
 *     operationId: getReceivedGiftsHistory
 *     summary: Get gifts received by the current user
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Received gifts history fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /gifts/favorites:
 *   get:
 *     tags: [Gifts]
 *     operationId: getFavoriteGifts
 *     summary: Get current user's favorited gifts
 *     responses:
 *       200: { description: User favorites fetched successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /gifts/favorites/toggle/{idOrSlug}:
 *   post:
 *     tags: [Gifts]
 *     operationId: toggleFavoriteGift
 *     summary: Toggle a gift in user's favorites
 *     parameters:
 *       - in: path
 *         name: idOrSlug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Favorite status toggled }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /gifts/{idOrSlug}/favorite:
 *   post:
 *     tags: [Gifts]
 *     operationId: toggleFavoriteGiftAlias
 *     summary: Toggle a gift in user's favorites (alias)
 *     parameters:
 *       - in: path
 *         name: idOrSlug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Favorite status toggled }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /gifts/{idOrSlug}:
 *   get:
 *     tags: [Gifts]
 *     operationId: getGiftByIdOrSlug
 *     summary: Get single gift details by ID or slug
 *     security: []
 *     parameters:
 *       - in: path
 *         name: idOrSlug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Gift details fetched }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /gifts/admin:
 *   post:
 *     tags: ["Admin - Gifts"]
 *     operationId: adminCreateGift
 *     summary: Create a virtual gift (Admin)
 *     description: Requires active admin account and `gifts.manage` permission. Audit logged.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       201: { description: Gift created successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /gifts/admin/{id}:
 *   patch:
 *     tags: ["Admin - Gifts"]
 *     operationId: adminUpdateGift
 *     summary: Update a virtual gift (Admin)
 *     description: Requires active admin account and `gifts.manage` permission. Audit logged.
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
 *             additionalProperties: true
 *     responses:
 *       200: { description: Gift updated successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: ["Admin - Gifts"]
 *     operationId: adminDeleteGift
 *     summary: Deactivate a virtual gift (Admin)
 *     description: Requires active admin account and `gifts.manage` permission. Audit logged.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Gift deactivated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /gifts/admin/credit-wallet:
 *   post:
 *     tags: ["Admin - Gifts"]
 *     operationId: adminCreditGiftCoins
 *     summary: Credit coins to a user's wallet (Admin)
 *     description: Requires active admin account and `gifts.manage` permission. Audit logged.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId, amount]
 *             properties:
 *               userId: { type: string }
 *               amount: { type: integer, minimum: 1 }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Coins credited successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /gifts/admin/wallet/credit:
 *   post:
 *     tags: ["Admin - Gifts"]
 *     operationId: adminCreditGiftCoinsAlias
 *     summary: Credit coins to a user's wallet (Admin alias)
 *     description: Requires active admin account and `gifts.manage` permission. Audit logged.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId, amount]
 *             properties:
 *               userId: { type: string }
 *               amount: { type: integer, minimum: 1 }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Coins credited successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
export {};
