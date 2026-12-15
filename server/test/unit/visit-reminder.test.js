import test from 'node:test';
import assert from 'node:assert/strict';
import { visitReminderTemplateValues } from '../../src/services/visit-reminder.js';

test('site visit reminder template receives customer, property, time, address, and map URL', () => {
  const result = visitReminderTemplateValues(
    'Hi {{1}}, visit {{2}} at {{3}}. Address: {{4}}. Map: {{5}}',
    ['Preeti', 'Saffron Residency', '15 Nov, 3 PM', 'Ajmer Road', 'https://maps.example/test'],
  );
  assert.deepEqual(result.parameters, [
    'Preeti',
    'Saffron Residency',
    '15 Nov, 3 PM',
    'Ajmer Road',
    'https://maps.example/test',
  ]);
  assert.match(result.preview, /15 Nov, 3 PM/);
  assert.match(result.preview, /Ajmer Road/);
  assert.match(result.preview, /https:\/\/maps\.example\/test/);
});

test('site visit reminder template is rejected if a required placeholder is missing', () => {
  assert.throws(
    () =>
      visitReminderTemplateValues('Visit {{1}} at {{3}}', [
        'Buyer',
        'Project',
        'Time',
        'Address',
        'Map',
      ]),
    /placeholders/,
  );
});
