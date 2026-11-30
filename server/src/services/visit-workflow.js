/**
 * Format human-readable visit metadata for chat confirmations.
 */
export function visitMessageDetails({ when, projectName, address, mapUrl } = {}) {
  const parts = [];
  if (when) {
    const formatted = new Date(when).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    parts.push(`Date & Time: ${formatted} IST`);
  }
  if (projectName) parts.push(`Project: ${projectName}`);
  if (address) parts.push(`Location: ${address}`);
  if (mapUrl) parts.push(`Map: ${mapUrl}`);
  return parts.length ? `(${parts.join(' | ')})` : '';
}

/**
 * Checks if a chat conversation history contains an explicit or agreed site visit schedule.
 */
export function parseCustomerVisitConfirmation(history = []) {
  if (!Array.isArray(history) || !history.length) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    const match = String(msg?.body || '').match(/\b\d{4}-\d{2}-\d{2}(?:T|\s+)\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?\b/i);
    if (match) {
      const d = new Date(match[0]);
      if (!isNaN(d.getTime())) return d.toISOString();
    }
  }
  return null;
}

/**
 * Parses employee-authored chat messages to detect if an explicit visit schedule was specified.
 */
export function parseEmployeeVisitConfirmation(text) {
  if (!text) return null;
  const match = String(text).match(/\b\d{4}-\d{2}-\d{2}(?:T|\s+)\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?\b/i);
  if (match) {
    const d = new Date(match[0]);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return null;
}

/**
 * Detects whether the customer conversation requests a site visit.
 */
export function conversationRequestsVisit(history = []) {
  if (!Array.isArray(history)) return false;
  const visitKeywords = /\b(site visit|visit|dekhne|aana|dekhna|aau|aaye|location|flat dekhna|office visit|project visit|kab aa|aana chahta|dekh sakte)\b/i;
  return history.some(m => m.sender === 'customer' && visitKeywords.test(String(m.body || '')));
}
