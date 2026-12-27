// Days as the task views count them. No React: tested from Node (test/desktop-tasks.test.ts).

/** Days from `now` to the next `weekStart` (Sunday 0), 1 to 7: a week ahead on that day itself. */
export const daysToWeekStart = (now: Date, weekStart: number): number => (weekStart - now.getDay() + 7) % 7 || 7;
