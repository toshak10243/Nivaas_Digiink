export function visitReminderTemplateValues(templateBody, values) {
  const indexes = [...String(templateBody || '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((match) =>
    Number(match[1]),
  );
  if (
    [1, 2, 3, 4, 5].some((index) => !indexes.includes(index)) ||
    indexes.some((index) => index < 1 || index > 5)
  ) {
    throw new Error(
      'Reminder template body must contain numbered placeholders {{1}} to {{5}} for customer, project, date/time, address, and map link.',
    );
  }
  return {
    parameters: indexes.map((index) => String(values[index - 1])),
    preview: String(templateBody).replace(/\{\{\s*(\d+)\s*\}\}/g, (_match, index) =>
      String(values[Number(index) - 1]),
    ),
  };
}
