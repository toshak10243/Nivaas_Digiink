import test from 'node:test';
import assert from 'node:assert/strict';
import {
  conversationRequestsVisit,
  hasSiteVisitRequest,
  parseCustomerVisitConfirmation,
  parseEmployeeVisitConfirmation,
  visitMessageDetails,
} from '../../src/services/visit-workflow.js';

const now = new Date('2026-11-01T04:00:00.000Z'); // 9:30 AM IST

test('visit interest is recognized without treating ordinary questions as a booking', () => {
  assert.equal(hasSiteVisitRequest('Can I schedule a site visit?'), true);
  assert.equal(hasSiteVisitRequest('What is the price for a 3 BHK?'), false);
  assert.equal(
    conversationRequestsVisit([{ sender: 'customer', body: 'I want to visit this weekend' }]),
    true,
  );
  assert.equal(
    conversationRequestsVisit([{ sender: 'ai', body: 'Would you like a visit?' }]),
    false,
  );
});

test('employee confirmation parses a future date/time in IST', () => {
  assert.equal(
    parseEmployeeVisitConfirmation('Site visit confirmed for 15 November 2026 at 3 PM', now),
    '2026-11-15T09:30:00.000Z',
  );
  assert.equal(
    parseEmployeeVisitConfirmation('Site visit confirmed for tomorrow at 11 AM', now),
    '2026-11-02T05:30:00.000Z',
  );
  assert.equal(
    parseEmployeeVisitConfirmation('Can we schedule a visit on 15 November at 3 PM?', now),
    null,
  );
});

test('invalid dates and past slots are rejected', () => {
  assert.equal(
    parseEmployeeVisitConfirmation('Site visit confirmed for 31 February 2027 at 3 PM', now),
    null,
  );
  assert.equal(
    parseEmployeeVisitConfirmation('Site visit confirmed for 1 November 2026 at 8 AM', now),
    null,
  );
});

test('customer confirmation uses the human agent proposal and links to the conversation', () => {
  const messages = [
    { sender: 'agent', body: 'Can we book a site visit on 15 Nov 2026 at 4 PM?' },
    { sender: 'customer', body: 'Yes, that works for me' },
  ];
  assert.equal(parseCustomerVisitConfirmation(messages, now), '2026-11-15T10:30:00.000Z');
  assert.equal(
    parseCustomerVisitConfirmation(
      [
        { sender: 'agent', body: 'Would you like to visit sometime?' },
        { sender: 'customer', body: 'Yes' },
      ],
      now,
    ),
    null,
  );
});

test('customer visit confirmation always includes date, time, address, and map directions', () => {
  const message = visitMessageDetails({
    when: '2026-11-15T09:30:00.000Z',
    projectName: 'Saffron Residency',
    address: 'Ajmer Road, Jaipur',
  });
  assert.match(message, /15 November 2026/);
  assert.match(message, /3:00 pm/i);
  assert.match(message, /Address: Ajmer Road, Jaipur/);
  assert.match(message, /google\.com\/maps\/search/);
});
