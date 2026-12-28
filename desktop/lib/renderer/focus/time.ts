// An event's local time on a 24-hour clock, with its day when that is not today.
import { useEffect, useState } from 'react';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LOOK_EVERY_MS = 60_000;

// "16:54" today, "22 Dec 16:54" on another day, "23 Dec 2025 16:54" in another year.
export function timeOf(ts: string, today: Date): string {
  const date = new Date(ts);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === today.toDateString()) return time;
  const year = date.getFullYear() === today.getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year} ${time}`;
}

// Today, also for a window that stays open over midnight.
export function useToday(): Date {
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    const look = setInterval(() => setDay(new Date().toDateString()), LOOK_EVERY_MS);
    return () => clearInterval(look);
  }, []);
  return new Date(day);
}
