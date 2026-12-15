import React, { useState } from 'react';
import { api } from '../api/index.js';
import { Icon, Pill } from './ui.jsx';

const categories = [
  ['allotment', 'Allotment'],
  ['agreement', 'Agreement'],
  ['payment', 'Payment receipt'],
  ['noc', 'NOC'],
  ['identity', 'Identity'],
  ['registry', 'Registry'],
  ['other', 'Other'],
];

export default function PossessionChecklist({ booking, admin = false, say, refresh }) {
  const checklist = booking.possession_checklist || {
    documents: [],
    work: [],
    ready: false,
    missing_documents: [],
    open_work: [],
  };
  const editable =
    admin && booking.handover_status !== 'completed' && booking.status !== 'cancelled';
  const [category, setCategory] = useState('payment');
  const [label, setLabel] = useState('Final payment receipt');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [notes, setNotes] = useState({});
  const [busy, setBusy] = useState(false);
  const action = async (path, body, success) => {
    setBusy(true);
    try {
      await api.post(path, body);
      refresh?.();
      say?.(success);
      return true;
    } catch (error) {
      say?.(error.message);
    } finally {
      setBusy(false);
    }
  };
  const patch = async (path, body, success) => {
    setBusy(true);
    try {
      await api.patch(path, body);
      refresh?.();
      say?.(success);
    } catch (error) {
      say?.(error.message);
    } finally {
      setBusy(false);
    }
  };
  const root = `/api/bookings/${booking.id}/possession`;
  return (
    <section className="card" style={{ marginTop: 14, marginBottom: 14 }}>
      <div className="card-h">
        <div>
          <h3>Possession checklist</h3>
          <small className="muted">
            Required documents and outstanding flat work before handover
          </small>
        </div>
        <Pill
          s={checklist.ready ? 'complete' : 'pending'}
          label={checklist.ready ? 'Ready' : 'Pending'}
        />
      </div>
      <div className="card-b">
        <b>Required documents</b>
        {(checklist.documents || []).map((row) => {
          const document = (booking.documents || []).find((item) => item.id === row.document_id);
          return (
            <div className="minirow" key={row.id} style={{ flexWrap: 'wrap', gap: 8 }}>
              <Icon name={row.state === 'missing' ? 'clock' : 'checkCircle'} />
              <div style={{ flex: 1, minWidth: 170 }}>
                <b>{row.label}</b>
                <small className="muted">
                  {row.state === 'received'
                    ? `Received: ${row.document_title}`
                    : row.state === 'waived'
                      ? `Waived: ${row.waiver_reason}`
                      : 'Document missing'}
                </small>
              </div>
              {document && (
                <a className="btn sm" href={document.url} target="_blank" rel="noreferrer">
                  Open file
                </a>
              )}
              {editable &&
                (row.state === 'waived' ? (
                  <button
                    className="btn sm ghost"
                    disabled={busy}
                    onClick={() =>
                      patch(`${root}/requirements/${row.id}`, { waived: false }, 'Waiver removed')
                    }
                  >
                    Restore requirement
                  </button>
                ) : (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      className="input"
                      style={{ maxWidth: 190 }}
                      placeholder="Waiver reason"
                      aria-label={`Waiver reason for ${row.label}`}
                      value={notes[row.id] || ''}
                      onChange={(event) =>
                        setNotes((current) => ({ ...current, [row.id]: event.target.value }))
                      }
                    />
                    <button
                      className="btn sm ghost"
                      disabled={busy || !notes[row.id]?.trim()}
                      onClick={() =>
                        patch(
                          `${root}/requirements/${row.id}`,
                          { waived: true, reason: notes[row.id] },
                          'Document requirement waived',
                        )
                      }
                    >
                      Waive
                    </button>
                  </div>
                ))}
            </div>
          );
        })}
        {editable && (
          <div
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginTop: 12 }}
          >
            <label>
              More required documents{' '}
              <select
                className="select"
                value={category}
                onChange={(event) => {
                  setCategory(event.target.value);
                  setLabel(categories.find(([key]) => key === event.target.value)?.[1] || '');
                }}
              >
                {categories
                  .filter(([key]) => !checklist.documents.some((row) => row.category === key))
                  .map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
            <input
              className="input"
              style={{ maxWidth: 220 }}
              placeholder="Document label"
              aria-label="Document label"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
            <button
              className="btn sm"
              disabled={
                busy ||
                !label.trim() ||
                !categories.some(
                  ([key]) =>
                    key === category && !checklist.documents.some((row) => row.category === key),
                )
              }
              onClick={() =>
                action(`${root}/requirements`, { category, label }, 'Required document added')
              }
            >
              Add requirement
            </button>
          </div>
        )}
        <h4 style={{ marginTop: 18 }}>Outstanding work</h4>
        {checklist.work?.length ? (
          checklist.work.map((row) => (
            <div className="minirow" key={row.id} style={{ flexWrap: 'wrap', gap: 8 }}>
              <Icon name={row.status === 'resolved' ? 'checkCircle' : 'clock'} />
              <div style={{ flex: 1, minWidth: 170 }}>
                <b>{row.title}</b>
                <small className="muted">
                  {row.detail ||
                    (row.status === 'resolved' ? row.resolution_note : 'Open before handover')}
                </small>
                {row.status === 'resolved' && row.detail && (
                  <small className="muted">Resolved: {row.resolution_note}</small>
                )}
              </div>
              <Pill s={row.status} label={row.status} />
              {editable &&
                (row.status === 'resolved' ? (
                  <button
                    className="btn sm ghost"
                    disabled={busy}
                    onClick={() =>
                      patch(`${root}/work/${row.id}`, { status: 'open' }, 'Work reopened')
                    }
                  >
                    Reopen
                  </button>
                ) : (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      className="input"
                      style={{ maxWidth: 190 }}
                      placeholder="Resolution note"
                      aria-label={`Resolution for ${row.title}`}
                      value={notes[row.id] || ''}
                      onChange={(event) =>
                        setNotes((current) => ({ ...current, [row.id]: event.target.value }))
                      }
                    />
                    <button
                      className="btn sm sun"
                      disabled={busy || !notes[row.id]?.trim()}
                      onClick={() =>
                        patch(
                          `${root}/work/${row.id}`,
                          { status: 'resolved', resolution_note: notes[row.id] },
                          'Work resolved',
                        )
                      }
                    >
                      Resolve
                    </button>
                  </div>
                ))}
            </div>
          ))
        ) : (
          <p className="muted">No outstanding work recorded.</p>
        )}
        {editable && (
          <div
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginTop: 12 }}
          >
            <input
              className="input"
              style={{ maxWidth: 200 }}
              placeholder="Work to finish"
              aria-label="Work to finish"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <input
              className="input"
              style={{ maxWidth: 260 }}
              placeholder="Details (optional)"
              aria-label="Work details"
              value={detail}
              onChange={(event) => setDetail(event.target.value)}
            />
            <button
              className="btn sm"
              disabled={busy || !title.trim()}
              onClick={async () => {
                if (await action(`${root}/work`, { title, detail }, 'Outstanding work added')) {
                  setTitle('');
                  setDetail('');
                }
              }}
            >
              Add work
            </button>
          </div>
        )}
        {!checklist.ready && (
          <p className="note" style={{ marginTop: 12 }}>
            Handover is waiting for{' '}
            {[...(checklist.missing_documents || []), ...(checklist.open_work || [])].join(', ')}.
          </p>
        )}
      </div>
    </section>
  );
}
