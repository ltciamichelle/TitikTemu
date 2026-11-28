/**
 * Pure operating-hours parser & live Open/Closed status evaluator.
 * Supports: "HH:MM-HH:MM", "24 hours", "Closed".
 */
export interface OpenStatus {
  isOpen: boolean;
  label: 'Open' | 'Closed';
  detail: string;
  hoursText: string;
}

const RANGE_RE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export function getOpenStatus(
  hours: string | null | undefined,
  now: Date = new Date()
): OpenStatus | null {
  if (!hours) return null;
  const trimmed = hours.trim();
  if (!trimmed) return null;

  if (/^24\s*hours?$/i.test(trimmed)) {
    return {
      isOpen: true,
      label: 'Open',
      detail: 'Open 24 hours',
      hoursText: '24 hours',
    };
  }

  if (/^closed$/i.test(trimmed)) {
    return {
      isOpen: false,
      label: 'Closed',
      detail: 'Closed today',
      hoursText: 'Closed',
    };
  }

  const m = trimmed.match(RANGE_RE);
  if (!m) return null;

  const openMin = Number(m[1]) * 60 + Number(m[2]);
  const closeMin = Number(m[3]) * 60 + Number(m[4]);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const openStr = `${m[1]}:${m[2]}`;
  const closeStr = `${m[3]}:${m[4]}`;

  const isOpen =
    openMin <= closeMin
      ? nowMin >= openMin && nowMin < closeMin
      : nowMin >= openMin || nowMin < closeMin;

  return {
    isOpen,
    label: isOpen ? 'Open' : 'Closed',
    detail: isOpen ? `Closes ${closeStr}` : `Opens ${openStr}`,
    hoursText: `${openStr}–${closeStr}`,
  };
}
