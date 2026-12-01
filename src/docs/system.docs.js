/**
 * @openapi
 * /health:
 *   get:
 *     tags: [System & Health]
 *     operationId: getHealth
 *     summary: Health check (server + database)
 *     description: Health check (server + database)
 *     security: []
 *     responses:
 *       200:
 *         description: Service and database are healthy
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string, example: ok }
 *                 timestamp: { type: string, format: date-time }
 *       503:
 *         description: Service or database is unhealthy
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string, example: unhealthy }
 *                 timestamp: { type: string, format: date-time }
 *
 * /settings/public:
 *   get:
 *     tags: [Settings]
 *     operationId: getPublicPlatformSettings
 *     summary: Get public non-sensitive runtime platform settings
 *     security: []
 *     responses:
 *       200: { description: Public platform configuration retrieved }
 */
export {};
