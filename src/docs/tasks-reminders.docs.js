/**
 * @openapi
 * /tasks:
 *   get:
 *     tags: [Tasks & Reminders]
 *     operationId: getUserTasks
 *     summary: List user's tasks
 *     responses:
 *       200: { description: Tasks retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   post:
 *     tags: [Tasks & Reminders]
 *     operationId: createUserTask
 *     summary: Create a task
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string, maxLength: 250 }
 *               assignee: { type: string, nullable: true }
 *               priority: { type: string, enum: [high, medium, low], default: medium }
 *               dueAt: { type: string, format: date-time, nullable: true }
 *               dueTextOriginal: { type: string, nullable: true }
 *               sourceChatId: { type: string, nullable: true }
 *               description: { type: string }
 *     responses:
 *       201: { description: Task created }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /tasks/{id}:
 *   patch:
 *     tags: [Tasks & Reminders]
 *     operationId: updateUserTask
 *     summary: Update a task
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
 *               title: { type: string, maxLength: 250 }
 *               assignee: { type: string, nullable: true }
 *               priority: { type: string, enum: [high, medium, low] }
 *               status: { type: string, enum: [open, done, pending, in_progress, completed, cancelled] }
 *               dueAt: { type: string, format: date-time, nullable: true }
 *     responses:
 *       200: { description: Task updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   delete:
 *     tags: [Tasks & Reminders]
 *     operationId: deleteUserTask
 *     summary: Delete a task (and linked reminders)
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Task deleted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /reminders/push-public-key:
 *   get:
 *     tags: [Tasks & Reminders]
 *     operationId: getReminderPushKey
 *     summary: Get VAPID public key for web push reminders
 *     responses:
 *       200: { description: Web push configuration retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /reminders:
 *   get:
 *     tags: [Tasks & Reminders]
 *     operationId: getUserReminders
 *     summary: List user's reminders
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [scheduled, fired, snoozed, dismissed, completed, missed] }
 *       - in: query
 *         name: upcoming
 *         schema: { type: string, enum: ["true", "false"] }
 *       - in: query
 *         name: overdue
 *         schema: { type: string, enum: ["true", "false"] }
 *     responses:
 *       200: { description: Reminders retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   post:
 *     tags: [Tasks & Reminders]
 *     operationId: createUserReminder
 *     summary: Create a reminder
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title, remindAt]
 *             properties:
 *               title: { type: string, maxLength: 250 }
 *               remindAt: { type: string, format: date-time }
 *               timezone: { type: string, default: Asia/Calcutta }
 *               originalPhrase: { type: string, maxLength: 500 }
 *               dateAssumed: { type: boolean }
 *               timeAssumed: { type: boolean }
 *               preReminderMinutes: { type: integer, minimum: 0, maximum: 1440, default: 10 }
 *               recurrence:
 *                 type: object
 *                 nullable: true
 *                 properties:
 *                   freq: { type: string, enum: [daily, weekly, monthly] }
 *                   interval: { type: integer, minimum: 1 }
 *                   byWeekday: { type: array, items: { type: integer, minimum: 0, maximum: 6 } }
 *               sourceChatId: { type: string, nullable: true }
 *               sourceChatType: { type: string, enum: [direct, group], nullable: true }
 *               sourceMessageId: { type: string, nullable: true }
 *               taskId: { type: string, nullable: true }
 *     responses:
 *       201: { description: Reminder created }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /reminders/{id}:
 *   patch:
 *     tags: [Tasks & Reminders]
 *     operationId: updateUserReminder
 *     summary: Update a reminder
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
 *               title: { type: string, maxLength: 250 }
 *               remindAt: { type: string, format: date-time }
 *               recurrence: { type: object, nullable: true }
 *     responses:
 *       200: { description: Reminder updated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   delete:
 *     tags: [Tasks & Reminders]
 *     operationId: deleteUserReminder
 *     summary: Delete a reminder
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Reminder deleted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /reminders/{id}/snooze:
 *   post:
 *     tags: [Tasks & Reminders]
 *     operationId: snoozeUserReminder
 *     summary: Snooze a reminder
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               preset: { type: string, enum: [10m, 1h, tomorrow], default: 10m }
 *               until: { type: string, format: date-time }
 *     responses:
 *       200: { description: Reminder snoozed }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /reminders/{id}/complete:
 *   post:
 *     tags: [Tasks & Reminders]
 *     operationId: completeUserReminder
 *     summary: Mark a reminder as completed
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Reminder completed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
export {};
