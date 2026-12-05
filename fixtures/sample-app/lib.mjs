export function validateTaskTitle(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Title must be a string' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Title is required' };
  }
  if (trimmed.length > 120) {
    return { ok: false, error: 'Title must be 120 characters or fewer' };
  }
  return { ok: true, value: trimmed };
}
