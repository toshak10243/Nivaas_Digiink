import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';

export function installWorkflowProviders(record) {
  const fetchLocally = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const target = new URL(url);
    if (target.hostname === '127.0.0.1' || target.hostname === 'localhost')
      return fetchLocally(url, options);
    if (target.hostname === 'graph.facebook.com') {
      if (target.pathname.endsWith('/tenant-test-lead-ad')) {
        return Response.json({
          id: 'tenant-test-lead-ad',
          campaign_id: 'fixture-campaign',
          field_data: [
            { name: 'full_name', values: ['Meta fixture lead'] },
            { name: 'phone_number', values: ['919923450086'] },
          ],
        });
      }
      if (target.pathname.endsWith('/message_templates')) {
        return Response.json({
          data: [
            {
              name: 'integration_visit_reminder',
              language: 'en',
              status: 'APPROVED',
              components: [
                {
                  type: 'BODY',
                  text: 'Hello {{1}}, visit {{2}} on {{3}}. Address: {{4}}. Map: {{5}}',
                },
              ],
            },
            {
              name: 'integration_emi_reminder',
              language: 'en',
              status: 'APPROVED',
              components: [
                { type: 'BODY', text: 'Hello {{1}}, EMI for {{2}} is due {{3}}: {{4}}' },
              ],
            },
            {
              name: 'integration_emi_overdue',
              language: 'en',
              status: 'APPROVED',
              components: [
                { type: 'BODY', text: 'Hello {{1}}, EMI for {{2}} was due {{3}}: {{4}}' },
              ],
            },
          ],
        });
      }
      if (target.pathname.endsWith('/messages')) {
        const payload = JSON.parse(options.body);
        const id = 'wamid.workflow-' + randomUUID();
        record({ channel: 'whatsapp', sender: target.pathname.split('/').at(-2), payload, id });
        return Response.json({ messages: [{ id }] });
      }
      if (target.pathname.endsWith('/media')) {
        record({ channel: 'whatsapp_media_upload', sender: target.pathname.split('/').at(-2) });
        return Response.json({ id: 'media.workflow-' + randomUUID() });
      }
    }
    if (target.hostname === 'generativelanguage.googleapis.com') {
      const prompt = JSON.parse(options.body).contents[0].parts[0].text;
      if (prompt.includes('Workflow Residences 2 BHK photos, video and floor plan')) {
        const answer = {
          reply: 'Here are the requested property visuals.',
          lead: {},
          photo_bhk: '2',
          temperature: 'warm',
        };
        return Response.json({
          candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }],
        });
      }
    }
    throw new Error(
      'External request blocked by integration test: ' + target.hostname + target.pathname,
    );
  };
  const createTransport = nodemailer.createTransport;
  nodemailer.createTransport = () => ({
    async sendMail(payload) {
      record({ channel: 'email', payload });
      return { messageId: 'workflow-email' };
    },
  });
  return () => {
    globalThis.fetch = fetchLocally;
    nodemailer.createTransport = createTransport;
  };
}
