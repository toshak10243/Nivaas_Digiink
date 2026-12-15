const DATE_RE =
  /\b(\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+\d{4})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:\s+\d{4})?|today|tomorrow)\b/i;
const VISIT_REQUEST_RE =
  /\b(site\s*visit|visit|come\s+(?:to|for)|schedule\s+(?:a\s+)?visit|book\s+(?:a\s+)?visit|visit\s+kar|site\s+dekh|dekhne\s+aana|aana\s+hai|milne\s+aana)\b/i;
const CONFIRM_RE =
  /\b(confirm(?:ed)?|booked|scheduled|fixed|finalized|locked|visit is on|site visit on)\b/i;

export function hasSiteVisitRequest(text = '') {
  return VISIT_REQUEST_RE.test(String(text));
}
export function conversationRequestsVisit(history = []) {
  return history.some(
    (message) => message.sender === 'customer' && hasSiteVisitRequest(message.body),
  );
}

// Employee messages are only auto-booked when they explicitly confirm a date and time.
// Interpret local date/time values as India Standard Time to match the CRM's visit UI.
export function parseEmployeeVisitConfirmation(text, now = new Date()) {
  const source = String(text || '');
  if (!CONFIRM_RE.test(source) || !VISIT_REQUEST_RE.test(source)) return null;
  const dateMatch = DATE_RE.exec(source);
  const timeMatch = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(
    source,
  );
  if (!dateMatch || !timeMatch) return null;
  const dateText = dateMatch[1].toLowerCase();
  let year, month, day;
  if (dateText === 'today' || dateText === 'tomorrow') {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const current = new Date(
      Date.UTC(
        Number(parts.find((x) => x.type === 'year').value),
        Number(parts.find((x) => x.type === 'month').value) - 1,
        Number(parts.find((x) => x.type === 'day').value) + (dateText === 'tomorrow' ? 1 : 0),
      ),
    );
    year = current.getUTCFullYear();
    month = current.getUTCMonth() + 1;
    day = current.getUTCDate();
  } else if (/^\d{4}-/.test(dateText)) {
    [year, month, day] = dateText.split('-').map(Number);
  } else {
    const months = [
      'jan',
      'feb',
      'mar',
      'apr',
      'may',
      'jun',
      'jul',
      'aug',
      'sep',
      'oct',
      'nov',
      'dec',
    ];
    const match = dateText.match(
      /^(?:(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)|([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?)(?:\s+(\d{4}))?$/i,
    );
    if (!match) return null;
    day = Number(match[1] || match[4]);
    month = months.findIndex((m) => m === (match[2] || match[3]).slice(0, 3)) + 1;
    year = Number(
      match[5] ||
        new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(now),
    );
    if (!match[5]) {
      const today = new Date(
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now),
      );
      const candidate = new Date(Date.UTC(year, month - 1, day));
      if (candidate < new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())))
        year++;
    }
  }
  let hour, minute;
  if (timeMatch[4] !== undefined) {
    hour = Number(timeMatch[4]);
    minute = Number(timeMatch[5]);
  } else {
    hour = Number(timeMatch[1]);
    minute = Number(timeMatch[2] || 0);
    if (timeMatch[3].toLowerCase() === 'pm' && hour < 12) hour += 12;
    if (timeMatch[3].toLowerCase() === 'am' && hour === 12) hour = 0;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59
  )
    return null;
  const utc = Date.UTC(year, month - 1, day, hour, minute) - 330 * 60_000;
  const result = new Date(utc);
  return result > now ? result.toISOString() : null;
}

/** Detect a buyer confirming a date or time proposed by a human employee in chat. */
export function parseCustomerVisitConfirmation(history = [], now = new Date()) {
  const customerIndex = history.map((message) => message.sender).lastIndexOf('customer');
  if (customerIndex < 0) return null;
  const customerText = String(history[customerIndex].body || '');
  const agentHistory = history
    .slice(0, customerIndex)
    .filter((message) => message.sender === 'agent');
  const previousAgent = agentHistory.at(-1)?.body || '';
  if (!agentHistory.length || !VISIT_REQUEST_RE.test(previousAgent)) return null;
  const affirmative =
    /\b(yes|yeah|yep|sure|okay|ok|confirmed|confirm|please\s+book|haan|han|theek|bilkul|works\s+for\s+me)\b/i.test(
      customerText,
    );
  if (
    DATE_RE.test(customerText) &&
    /\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b/i.test(
      customerText,
    )
  ) {
    return parseEmployeeVisitConfirmation(`Site visit confirmed ${customerText}`, now);
  }
  if (!affirmative) return null;
  return parseEmployeeVisitConfirmation(`${previousAgent} confirmed`, now);
}

export function visitMessageDetails({ when, projectName, address, mapUrl }) {
  const date = new Date(when).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'long',
    timeStyle: 'short',
  });
  const visitAddress = address || 'Please contact the sales team for the site address';
  const directions =
    mapUrl ||
    (address
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
      : 'Please contact the sales team for directions');
  return `Site visit confirmed for ${date} IST${projectName ? ` at ${projectName}` : ''}. Address: ${visitAddress}. Map: ${directions}`;
}
