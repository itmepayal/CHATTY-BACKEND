/**
 * @openapi
 * /stickers/discover:
 *   get:
 *     tags: [Stickers]
 *     operationId: getStickerDiscover
 *     summary: Get sticker marketplace discover feed
 *     responses:
 *       200: { description: Discover feed retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/packs:
 *   get:
 *     tags: [Stickers]
 *     operationId: getStickerPacks
 *     summary: Browse sticker packs in marketplace
 *     parameters:
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *       - in: query
 *         name: sort
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *       - in: query
 *         name: includeAllStatuses
 *         schema: { type: string, enum: ["true", "false"] }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Sticker packs retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/marketplace:
 *   get:
 *     tags: [Stickers]
 *     operationId: getStickerMarketplaceAlias
 *     summary: Browse sticker marketplace (alias)
 *     parameters:
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200: { description: Sticker marketplace retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/categories:
 *   get:
 *     tags: [Stickers]
 *     operationId: getStickerCategories
 *     summary: Get sticker categories with pack counts
 *     responses:
 *       200: { description: Sticker categories retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/packs/{packId}:
 *   get:
 *     tags: [Stickers]
 *     operationId: getStickerPackDetails
 *     summary: Get details and stickers for a pack
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack details retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /stickers/search:
 *   get:
 *     tags: [Stickers]
 *     operationId: searchStickers
 *     summary: Search stickers and sticker packs
 *     parameters:
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 40, maximum: 100 }
 *     responses:
 *       200: { description: Search results returned }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/library:
 *   get:
 *     tags: [Stickers]
 *     operationId: getUserStickerLibrary
 *     summary: Get current user's installed sticker packs
 *     responses:
 *       200: { description: User sticker library retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/favorites:
 *   get:
 *     tags: [Stickers]
 *     operationId: getFavoriteStickers
 *     summary: Get current user's favorite stickers
 *     responses:
 *       200: { description: Favorite stickers retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/recent:
 *   get:
 *     tags: [Stickers]
 *     operationId: getRecentStickers
 *     summary: Get recently used stickers
 *     responses:
 *       200: { description: Recent stickers retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   delete:
 *     tags: [Stickers]
 *     operationId: clearRecentStickers
 *     summary: Clear recently used stickers
 *     responses:
 *       200: { description: Recent stickers cleared }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/packs/{packId}/install:
 *   post:
 *     tags: [Stickers]
 *     operationId: installStickerPack
 *     summary: Install a sticker pack to user library
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack installed successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   delete:
 *     tags: [Stickers]
 *     operationId: uninstallStickerPack
 *     summary: Remove a sticker pack from user library
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack removed from library }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/install/{packId}:
 *   post:
 *     tags: [Stickers]
 *     operationId: installStickerPackAlias
 *     summary: Install a sticker pack (alias)
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack installed successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/uninstall/{packId}:
 *   post:
 *     tags: [Stickers]
 *     operationId: uninstallStickerPackAlias
 *     summary: Uninstall a sticker pack (POST alias)
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack removed from library }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/packs/{packId}/purchase:
 *   post:
 *     tags: [Stickers]
 *     operationId: purchaseStickerPack
 *     summary: Purchase a premium sticker pack with coins
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack purchased successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/purchase/{packId}:
 *   post:
 *     tags: [Stickers]
 *     operationId: purchaseStickerPackAlias
 *     summary: Purchase a premium sticker pack (alias)
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack purchased successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/{stickerId}/favorite:
 *   post:
 *     tags: [Stickers]
 *     operationId: toggleFavoriteSticker
 *     summary: Toggle favorite status for a sticker
 *     parameters:
 *       - in: path
 *         name: stickerId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Favorite status toggled }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/favorites/{stickerId}:
 *   post:
 *     tags: [Stickers]
 *     operationId: toggleFavoriteStickerAlias
 *     summary: Toggle favorite status for a sticker (alias)
 *     parameters:
 *       - in: path
 *         name: stickerId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Favorite status toggled }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/packs/reorder:
 *   post:
 *     tags: [Stickers]
 *     operationId: reorderStickerPacks
 *     summary: Reorder installed sticker packs
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderedPackIds]
 *             properties:
 *               orderedPackIds: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Packs reordered successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/library/order:
 *   put:
 *     tags: [Stickers]
 *     operationId: reorderStickerPacksAlias
 *     summary: Reorder installed sticker packs (PUT alias)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderedPackIds]
 *             properties:
 *               orderedPackIds: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Packs reordered successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/creators/packs:
 *   post:
 *     tags: [Stickers]
 *     operationId: createStickerPackDraft
 *     summary: Create a creator sticker pack draft
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       201: { description: Sticker pack draft created }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/creator/packs:
 *   post:
 *     tags: [Stickers]
 *     operationId: createStickerPackDraftAlias
 *     summary: Create a creator sticker pack draft (alias)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       201: { description: Sticker pack draft created }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   get:
 *     tags: [Stickers]
 *     operationId: getMyCreatorStickerPacksAlias
 *     summary: Get current user's creator sticker packs (alias)
 *     responses:
 *       200: { description: Creator packs fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/creators/packs/{packId}/stickers:
 *   post:
 *     tags: [Stickers]
 *     operationId: uploadPackStickers
 *     summary: Upload sticker files to a creator pack
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               files: { type: array, items: { type: string, format: binary } }
 *               stickers: { type: array, items: { type: string, format: binary } }
 *               metadata: { type: string }
 *     responses:
 *       200: { description: Stickers uploaded }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/creator/packs/{packId}/stickers:
 *   post:
 *     tags: [Stickers]
 *     operationId: uploadPackStickersAlias
 *     summary: Upload sticker files to a creator pack (alias)
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               files: { type: array, items: { type: string, format: binary } }
 *               stickers: { type: array, items: { type: string, format: binary } }
 *               metadata: { type: string }
 *     responses:
 *       200: { description: Stickers uploaded }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/creators/packs/{packId}/submit:
 *   post:
 *     tags: [Stickers]
 *     operationId: submitStickerPackForReview
 *     summary: Submit a creator sticker pack for admin review
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Pack submitted for review }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/creator/packs/{packId}/submit:
 *   post:
 *     tags: [Stickers]
 *     operationId: submitStickerPackForReviewAlias
 *     summary: Submit a creator sticker pack for admin review (alias)
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Pack submitted for review }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/creators/my-packs:
 *   get:
 *     tags: [Stickers]
 *     operationId: getMyCreatorStickerPacks
 *     summary: Get current user's creator sticker packs
 *     responses:
 *       200: { description: Creator packs fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /stickers/integrity:
 *   get:
 *     tags: ["Admin - Stickers"]
 *     operationId: getStickerAssetIntegrityReport
 *     summary: Get sticker asset integrity report (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     responses:
 *       200: { description: Integrity report generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/integrity:
 *   get:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminGetStickerAssetIntegrityReport
 *     summary: Get sticker asset integrity report (Admin alias)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     responses:
 *       200: { description: Integrity report generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/integrity/scan:
 *   post:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminScanStickerIntegrity
 *     summary: Trigger a sticker asset integrity scan (Admin)
 *     description: Requires active admin account and `stickers.manage` permission. Audit logged.
 *     responses:
 *       200: { description: Integrity scan completed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/analytics:
 *   get:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminGetStickerMarketplaceAnalytics
 *     summary: Get sticker marketplace analytics (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     responses:
 *       200: { description: Sticker marketplace analytics fetched }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/categories:
 *   get:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminGetStickerCategories
 *     summary: List all sticker categories including inactive (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     responses:
 *       200: { description: Categories retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminCreateStickerCategory
 *     summary: Create a sticker category (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, slug]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 60 }
 *               slug: { type: string, minLength: 1, maxLength: 60 }
 *               description: { type: string, maxLength: 300 }
 *               icon: { type: string, maxLength: 40, default: Sparkles }
 *               displayOrder: { type: integer, default: 0 }
 *               isActive: { type: boolean, default: true }
 *     responses:
 *       201: { description: Category created }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *
 * /stickers/admin/categories/{categoryId}:
 *   patch:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminUpdateStickerCategory
 *     summary: Update a sticker category (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     parameters:
 *       - in: path
 *         name: categoryId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, maxLength: 60 }
 *               slug: { type: string, maxLength: 60 }
 *               description: { type: string, maxLength: 300 }
 *               icon: { type: string, maxLength: 40 }
 *               displayOrder: { type: integer }
 *               isActive: { type: boolean }
 *     responses:
 *       200: { description: Category updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   delete:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminDeleteStickerCategory
 *     summary: Delete a sticker category (Admin)
 *     description: Requires active admin account and `stickers.manage` permission. Supports `reassignTo` query or body field.
 *     parameters:
 *       - in: path
 *         name: categoryId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: reassignTo
 *         schema: { type: string }
 *     responses:
 *       200: { description: Category deleted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *
 * /stickers/admin/pending:
 *   get:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminGetPendingStickerPacks
 *     summary: List pending sticker packs awaiting review (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     responses:
 *       200: { description: Pending packs retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/disabled-packs:
 *   get:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminGetDisabledStickerPacks
 *     summary: List disabled sticker packs (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     responses:
 *       200: { description: Disabled packs retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/packs/bulk-restore:
 *   post:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminBulkRestoreStickerPacks
 *     summary: Bulk restore disabled sticker packs (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [packIds]
 *             properties:
 *               packIds: { type: array, items: { type: string } }
 *               notes: { type: string }
 *     responses:
 *       200: { description: Packs bulk restored }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/packs/{packId}/disable:
 *   post:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminDisableStickerPack
 *     summary: Disable a sticker pack (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     parameters:
 *       - in: path
 *         name: packId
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
 *               reason: { type: string }
 *               notes: { type: string }
 *     responses:
 *       200: { description: Sticker pack disabled }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/packs/{packId}/restore:
 *   post:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminRestoreStickerPack
 *     summary: Restore a disabled sticker pack (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               notes: { type: string }
 *     responses:
 *       200: { description: Sticker pack restored }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/packs/{packId}/status:
 *   post:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminUpdateStickerPackStatus
 *     summary: Approve, reject, or disable a sticker pack (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string }
 *               rejectionReason: { type: string }
 *               notes: { type: string }
 *     responses:
 *       200: { description: Sticker pack status updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /stickers/admin/packs/{packId}:
 *   patch:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminUpdateStickerPack
 *     summary: Update sticker pack metadata or pricing (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, maxLength: 80 }
 *               description: { type: string, maxLength: 400 }
 *               category: { type: string, maxLength: 60 }
 *               isFeatured: { type: boolean }
 *               isPremium: { type: boolean }
 *               coinPrice: { type: number, minimum: 0, maximum: 100000 }
 *               displayOrder: { type: integer, minimum: 0, maximum: 9999 }
 *     responses:
 *       200: { description: Sticker pack updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: ["Admin - Stickers"]
 *     operationId: adminDeleteStickerPack
 *     summary: Permanently delete a sticker pack (Admin)
 *     description: Requires active admin account and `stickers.manage` permission.
 *     parameters:
 *       - in: path
 *         name: packId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sticker pack deleted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
export {};
