/**
 * @openapi
 * components:
 *   schemas:
 *     ECPublicJwk:
 *       type: object
 *       required: [kty, crv, x, y]
 *       properties:
 *         kty: { type: string, example: EC }
 *         crv: { type: string, example: P-256 }
 *         x: { type: string, example: f83OJ3D2xFNT4MgTL3NtYTQVOBmGuyJM7AEurNWBf5o }
 *         y: { type: string, example: x_daftdaecAnRNOe0Ska-5XDmpST783dG772fFltN2k }
 *
 *     MessageKeyEnvelope:
 *       type: object
 *       required: [deviceId, userId, iv]
 *       properties:
 *         deviceId: { type: string, example: 8a1f3d2c-1234-4abc-9def-0123456789ab }
 *         userId: { type: string, example: 665f1c2e9b1e8a0012a4b123 }
 *         wrappedKey: { type: string, description: Canonical wrapped AES-256 message key (v2:<ephemPub>:<wrapped>) }
 *         encryptedKey: { type: string, description: Optional input alias normalized to wrappedKey before storage }
 *         iv: { type: string, description: Base64 12-byte AES-GCM IV }
 *         keyVersion: { type: integer, example: 1, nullable: true }
 *
 *     E2EEStatus:
 *       type: object
 *       properties:
 *         hasPublicKey: { type: boolean, example: true }
 *         hasBackup: { type: boolean, example: true }
 *         publicKeyUpdatedAt: { type: string, format: date-time, nullable: true }
 *         backupVersion: { type: integer, example: 1, nullable: true }
 *         backupUpdatedAt: { type: string, format: date-time, nullable: true }
 *
 *     E2EEKeyRegistration:
 *       type: object
 *       required: [publicKey, encryptedPrivateKey]
 *       properties:
 *         publicKey:
 *           $ref: '#/components/schemas/ECPublicJwk'
 *         encryptedPrivateKey:
 *           type: string
 *           description: Client-encrypted private key payload (stringified ciphertext or envelope)
 *           example: "eyJpdiI6IlhYZXMiLCJjaXBoZXIiOiJkR2hsY3k..."
 *         backupVersion:
 *           type: integer
 *           default: 1
 *           example: 1
 *
 *     E2EEBackupPayload:
 *       type: object
 *       properties:
 *         encryptedPrivateKey: { type: string }
 *         backupVersion: { type: integer, example: 1 }
 *         backupUpdatedAt: { type: string, format: date-time, nullable: true }
 *         publicKey: { $ref: '#/components/schemas/ECPublicJwk' }
 *
 *     E2EEResetRequest:
 *       type: object
 *       required: [password, confirm]
 *       properties:
 *         password: { type: string, example: "Secret123!" }
 *         confirm: { type: string, example: "RESET_E2EE_IDENTITY" }
 *
 * /e2ee/status:
 *   get:
 *     tags: [E2EE]
 *     summary: Get user E2EE public key and backup status
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: E2EE status
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/E2EEStatus'
 *
 * /e2ee/keys:
 *   post:
 *     tags: [E2EE]
 *     summary: Register initial public key and encrypted private key backup (and optional device)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/E2EEKeyRegistration'
 *     responses:
 *       201:
 *         description: Keys and backup registered successfully
 *       409:
 *         description: Public key already exists for this account
 *
 * /e2ee/verify-public-key:
 *   post:
 *     tags: [E2EE]
 *     summary: Verify client public key and optional device key against registered server identity
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [publicKey]
 *             properties:
 *               publicKey: { $ref: '#/components/schemas/ECPublicJwk' }
 *               deviceId: { type: string, minLength: 1, maxLength: 128 }
 *     responses:
 *       200:
 *         description: Verification status returned ({ verified, matchesAccountKey, matchesDeviceKey })
 *
 * /e2ee/backup:
 *   get:
 *     tags: [E2EE]
 *     summary: Retrieve encrypted private key backup
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Encrypted key backup returned
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/E2EEBackupPayload'
 *       404:
 *         description: No backup found
 *   put:
 *     tags: [E2EE]
 *     summary: Update encrypted private key backup without altering public key
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [encryptedPrivateKey]
 *             properties:
 *               encryptedPrivateKey: { type: string }
 *               backupVersion: { type: integer, example: 2 }
 *     responses:
 *       200:
 *         description: Backup updated
 *
 * /e2ee/reset:
 *   post:
 *     tags: [E2EE]
 *     summary: Reset E2EE identity and backups
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/E2EEResetRequest'
 *     responses:
 *       200:
 *         description: E2EE identity reset successfully
 *
 * /messages/e2ee/public-key/{id}:
 *   get:
 *     tags: [E2EE]
 *     summary: Fetch public key of a specific user
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Public key found
 *       404:
 *         description: User or key not found
 *
 * /messages/e2ee/public-keys:
 *   post:
 *     tags: [E2EE]
 *     summary: Batch fetch public keys for multiple users
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds]
 *             properties:
 *               userIds:
 *                 type: array
 *                 items: { type: string }
 *     responses:
 *       200:
 *         description: List of user public keys
 *
 * /e2ee/public-key/{id}:
 *   get:
 *     tags: [E2EE]
 *     operationId: getE2eePublicKey
 *     summary: Fetch public key of a specific user
 *     parameters:
 *       - $ref: '#/components/parameters/UserId'
 *     responses:
 *       200: { description: Public key retrieved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /e2ee/public-keys:
 *   post:
 *     tags: [E2EE]
 *     operationId: getE2eePublicKeysBatch
 *     summary: Batch fetch public keys for multiple users
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds]
 *             properties:
 *               userIds:
 *                 type: array
 *                 minItems: 1
 *                 items: { type: string }
 *     responses:
 *       200: { description: Public keys retrieved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /e2ee/devices:
 *   get:
 *     tags: [E2EE]
 *     operationId: getE2eeDevices
 *     summary: List registered E2EE devices for current user
 *     parameters:
 *       - in: query
 *         name: includeRevoked
 *         schema: { type: string, enum: ["true", "false"] }
 *     responses:
 *       200: { description: Devices retrieved successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   post:
 *     tags: [E2EE]
 *     operationId: registerE2eeDevice
 *     summary: Register a new E2EE device public key
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId, publicKey]
 *             properties:
 *               deviceId: { type: string, minLength: 1, maxLength: 128 }
 *               publicKey: { $ref: '#/components/schemas/ECPublicJwk' }
 *               deviceName: { type: string, maxLength: 100 }
 *     responses:
 *       201: { description: Device key registered successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /e2ee/devices/heartbeat:
 *   post:
 *     tags: [E2EE]
 *     operationId: heartbeatE2eeDevice
 *     summary: Update device last-seen heartbeat
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId]
 *             properties:
 *               deviceId: { type: string, minLength: 1, maxLength: 128 }
 *     responses:
 *       200: { description: Device heartbeat updated successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /e2ee/devices/{deviceId}:
 *   patch:
 *     tags: [E2EE]
 *     operationId: renameE2eeDevice
 *     summary: Rename an active registered E2EE device
 *     parameters:
 *       - in: path
 *         name: deviceId
 *         required: true
 *         schema: { type: string, maxLength: 128 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceName]
 *             properties:
 *               deviceName: { type: string, minLength: 1, maxLength: 100 }
 *     responses:
 *       200: { description: Device renamed successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Revoked device cannot be renamed }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: [E2EE]
 *     operationId: revokeE2eeDevice
 *     summary: Revoke a registered E2EE device
 *     parameters:
 *       - in: path
 *         name: deviceId
 *         required: true
 *         schema: { type: string, maxLength: 128 }
 *     responses:
 *       200: { description: Device revoked successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /e2ee/devices/rotate:
 *   post:
 *     tags: [E2EE]
 *     operationId: rotateE2eeDeviceKey
 *     summary: Rotate a device's E2EE public key
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId, newPublicKey]
 *             properties:
 *               deviceId: { type: string, minLength: 1, maxLength: 128 }
 *               newPublicKey: { $ref: '#/components/schemas/ECPublicJwk' }
 *               deviceName: { type: string, maxLength: 100 }
 *     responses:
 *       200: { description: Device key rotated successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /e2ee/devices/public-keys:
 *   post:
 *     tags: [E2EE]
 *     operationId: getE2eeDevicesPublicKeys
 *     summary: Batch fetch active device public keys for multiple users
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds]
 *             properties:
 *               userIds:
 *                 type: array
 *                 minItems: 1
 *                 items: { type: string }
 *     responses:
 *       200: { description: Device public keys retrieved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /messages/e2ee/devices/public-keys:
 *   post:
 *     tags: [E2EE]
 *     operationId: getMessagesE2eeDevicesPublicKeys
 *     summary: Batch fetch active device public keys for multiple users (messages alias)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds]
 *             properties:
 *               userIds:
 *                 type: array
 *                 minItems: 1
 *                 items: { type: string }
 *     responses:
 *       200: { description: Device public keys retrieved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /e2ee/devices/link/request:
 *   post:
 *     tags: [E2EE]
 *     operationId: requestE2eeDeviceLink
 *     summary: Request a new device linking session
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ephemeralPublicKey, deviceId]
 *             properties:
 *               ephemeralPublicKey: { $ref: '#/components/schemas/ECPublicJwk' }
 *               deviceId: { type: string, minLength: 1, maxLength: 128 }
 *               deviceName: { type: string, maxLength: 100 }
 *     responses:
 *       201: { description: Device linking session created successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /e2ee/devices/link/status/{linkSessionId}:
 *   get:
 *     tags: [E2EE]
 *     operationId: getE2eeDeviceLinkStatus
 *     summary: Poll status of a device linking session
 *     parameters:
 *       - in: path
 *         name: linkSessionId
 *         required: true
 *         schema: { type: string, maxLength: 128 }
 *     responses:
 *       200: { description: Device linking session status retrieved successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /e2ee/devices/link/pin/{linkingPin}:
 *   get:
 *     tags: [E2EE]
 *     operationId: lookupE2eePendingLinkSession
 *     summary: Lookup a pending device linking session by PIN
 *     parameters:
 *       - in: path
 *         name: linkingPin
 *         required: true
 *         schema: { type: string, maxLength: 20 }
 *     responses:
 *       200: { description: Pending device linking session retrieved successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /e2ee/devices/link/approve:
 *   post:
 *     tags: [E2EE]
 *     operationId: approveE2eeDeviceLink
 *     summary: Approve a pending device linking session with encrypted key payload
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [encryptedPayload, approverDeviceId]
 *             properties:
 *               linkSessionId: { type: string }
 *               linkingPin: { type: string }
 *               approverDeviceId: { type: string }
 *               encryptedPayload:
 *                 type: object
 *                 required: [ciphertext, iv]
 *                 properties:
 *                   ciphertext: { type: string }
 *                   iv: { type: string }
 *                   approverDeviceId: { type: string }
 *     responses:
 *       200: { description: Device linking session approved successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /e2ee/devices/link/{linkSessionId}:
 *   delete:
 *     tags: [E2EE]
 *     operationId: cancelE2eeDeviceLink
 *     summary: Cancel a pending device linking session
 *     parameters:
 *       - in: path
 *         name: linkSessionId
 *         required: true
 *         schema: { type: string, maxLength: 128 }
 *     responses:
 *       200: { description: Device linking session cancelled successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /e2ee/mls/status:
 *   get:
 *     tags: [E2EE]
 *     operationId: getE2eeMlsStatus
 *     summary: Get RFC 9420 MLS protocol readiness and active device capabilities
 *     responses:
 *       200: { description: MLS protocol capabilities retrieved successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /e2ee/mls/key-packages:
 *   post:
 *     tags: [E2EE]
 *     operationId: uploadMlsKeyPackages
 *     summary: Publish a batch of public RFC 9420 KeyPackages for an owned active device
 *     responses:
 *       201: { description: MLS KeyPackages uploaded successfully }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /e2ee/mls/key-packages/count:
 *   get:
 *     tags: [E2EE]
 *     operationId: getMlsKeyPackageCount
 *     summary: Retrieve remaining available KeyPackages for an owned device
 *     parameters:
 *       - in: query
 *         name: deviceId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: MLS KeyPackage count retrieved successfully }
 *
 * /e2ee/mls/key-packages/claim:
 *   post:
 *     tags: [E2EE]
 *     operationId: claimMlsKeyPackages
 *     summary: Atomically consume one KeyPackage per active device of authorized target users
 *     responses:
 *       200: { description: MLS KeyPackages claimed successfully }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /e2ee/mls/conversations/init:
 *   post:
 *     tags: [E2EE]
 *     operationId: initMlsConversation
 *     summary: Initialize public MLS relay metadata for an authorized DM or Group conversation
 *     responses:
 *       201: { description: MLS conversation relay initialized successfully }
 *       409: { $ref: '#/components/responses/Conflict' }
 *
 * /e2ee/mls/conversations/{conversationType}/{conversationId}:
 *   get:
 *     tags: [E2EE]
 *     operationId: getMlsConversationState
 *     summary: Get public MLS epoch state and active participant device credentials
 *     responses:
 *       200: { description: MLS conversation state retrieved successfully }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /e2ee/mls/conversations/{mlsGroupId}/sync:
 *   get:
 *     tags: [E2EE]
 *     operationId: syncMlsConversationEvents
 *     summary: Sync ordered MLS Proposals and Commits after a given epoch/sequence
 *     responses:
 *       200: { description: MLS conversation events synced successfully }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /e2ee/mls/messages/relay:
 *   post:
 *     tags: [E2EE]
 *     operationId: relayMlsMessage
 *     summary: Relay an opaque MLS Proposal, Commit (+ Welcomes), or Application message
 *     responses:
 *       201: { description: MLS payload relayed successfully }
 *       409: { description: Epoch mismatch or concurrent commit conflict }
 *
 * /e2ee/mls/welcomes:
 *   get:
 *     tags: [E2EE]
 *     operationId: listPendingMlsWelcomes
 *     summary: List pending unacknowledged MLS Welcomes for the owned device
 *     responses:
 *       200: { description: Pending MLS Welcomes retrieved successfully }
 *
 * /e2ee/mls/welcomes/{welcomeId}/ack:
 *   post:
 *     tags: [E2EE]
 *     operationId: ackMlsWelcome
 *     summary: Acknowledge receipt/processing of a pending MLS Welcome for the owned device
 *     responses:
 *       200: { description: MLS Welcome acknowledged successfully }
 */
export {};
