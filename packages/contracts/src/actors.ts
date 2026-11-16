/**
 * Who caused a change, as recorded on order timelines, stock movements, imports and flags:
 * `user:<id>` for customers, `admin:<id>` for back-office staff, `system:<process>` for automation.
 */
export const staffActor = (userId: string) => `admin:${userId}`;
