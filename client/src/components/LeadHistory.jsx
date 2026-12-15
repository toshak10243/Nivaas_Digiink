import React from 'react';
import { Icon } from './ui.jsx';
import { dateTime } from '../lib/format.js';

export default function LeadHistory({ history, leadNumber }) {
  if (!history) return null;
  const rows = [
    ...(history.events || []).map((item) => ({
      ...item,
      label: item.kind === 'call' ? 'Call' : item.kind === 'note' ? 'Note' : 'Activity',
      detail: item.body,
      at: item.created_at,
      by: item.actor,
    })),
    ...(history.visits || []).map((item) => ({
      ...item,
      label: 'Site visit',
      detail: `${item.project_name || 'Project'} · ${item.status}${item.feedback ? ` · ${item.feedback}` : ''}`,
      at: item.scheduled_at,
      by: item.agent,
    })),
    ...(history.messages || []).map((item) => ({
      ...item,
      label: item.sender === 'customer' ? 'WhatsApp from client' : `WhatsApp ${item.sender}`,
      detail: item.body,
      at: item.created_at,
    })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  return (
    <section className="card" style={{ marginTop: 14, padding: 16 }}>
      <div className="eyebrow" style={{ marginBottom: 10 }}>
        Lead history · {leadNumber}
      </div>
      {rows.length ? (
        rows.map((item, index) => (
          <div className="minirow" key={`${item.label}-${item.id}-${index}`}>
            <Icon
              name={
                item.label === 'Call'
                  ? 'phone'
                  : item.label === 'Site visit'
                    ? 'calendar'
                    : item.label.startsWith('WhatsApp')
                      ? 'chat'
                      : 'file'
              }
            />
            <span style={{ flex: 1 }}>
              <b>{item.label}</b> · {item.detail}
              <small className="muted">
                {' '}
                · {dateTime(item.at)}
                {item.by ? ` · ${item.by}` : ''}
              </small>
            </span>
          </div>
        ))
      ) : (
        <span className="muted">No activity recorded yet.</span>
      )}
      {(history.documents || []).length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="eyebrow" style={{ marginBottom: 8 }}>
            Lead documents
          </div>
          {history.documents.map((document) => (
            <a
              key={document.id}
              className="minirow"
              href={document.url}
              target="_blank"
              rel="noreferrer"
            >
              <Icon name="file" />
              <span style={{ flex: 1 }}>
                {document.title}
                <small className="muted"> · {dateTime(document.created_at)}</small>
              </span>
              <Icon name="download" />
            </a>
          ))}
        </div>
      )}
    </section>
  );
}
