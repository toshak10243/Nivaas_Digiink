import React from 'react';
import { Icon } from './ui.jsx';
import { dateTime } from '../lib/format.js';

const icons = {
  lead: 'user',
  booking: 'receipt',
  payment: 'rupee',
  emi: 'rupee',
  handover: 'home',
  status: 'receipt',
  registry: 'file',
  visit: 'calendar',
  call: 'phone',
  message: 'chat',
  document: 'file',
};

export default function BuyerTimeline({ timeline = [], leadNumber, compact = false }) {
  return (
    <section
      className={compact ? '' : 'card'}
      style={compact ? {} : { marginTop: 14, padding: 16 }}
    >
      <div className="eyebrow" style={{ marginBottom: 10 }}>
        Journey · {leadNumber}
      </div>
      {timeline.length ? (
        <div className="timeline">
          {timeline.map((row) => (
            <div className="tl" key={`${row.kind}-${row.id}`}>
              <i
                className={
                  ['booking', 'payment', 'emi', 'handover', 'status'].includes(row.kind) ? 's' : ''
                }
              />
              <span style={{ flex: 1 }}>
                <b>
                  <Icon
                    name={icons[row.kind] || 'file'}
                    style={{ width: 14, height: 14, verticalAlign: -2, marginRight: 5 }}
                  />
                  {row.label}
                </b>
                {row.detail && <span> · {row.detail}</span>}
                <small className="muted">
                  {dateTime(row.at)}
                  {row.actor ? ` · ${row.actor}` : ''}
                </small>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <span className="muted">No activity recorded yet.</span>
      )}
    </section>
  );
}
