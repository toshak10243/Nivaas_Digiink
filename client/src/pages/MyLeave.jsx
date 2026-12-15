import React, { useState } from 'react';
import { api } from '../api/index.js';
import { Icon, Field, useLoad, Loading, Empty, Pill } from '../components/ui.jsx';
import { date } from '../lib/format.js';

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const types = [
  ['annual', 'Annual'],
  ['sick', 'Sick'],
  ['casual', 'Casual'],
  ['unpaid', 'Unpaid'],
  ['other', 'Other'],
];

export default function MyLeave({ say }) {
  const [rows, reload] = useLoad(() => api.get('/api/hr/leave-requests/mine'), []);
  const [form, setForm] = useState({
    start_day: today(),
    end_day: today(),
    leave_type: 'annual',
    reason: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const submit = async () => {
    setBusy(true);
    try {
      await api.post('/api/hr/leave-requests', form);
      await reload();
      setForm({ start_day: today(), end_day: today(), leave_type: 'annual', reason: '' });
      say('Leave request sent');
    } catch (error) {
      say(error.message);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async (row) => {
    setBusy(true);
    try {
      await api.post(`/api/hr/leave-requests/${row.id}/cancel`, {});
      await reload();
      say('Leave request cancelled');
    } catch (error) {
      say(error.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="page wide">
      <div className="pagehead">
        <div>
          <h2>My leave</h2>
          <p>Request time away and track the admin decision.</p>
        </div>
      </div>
      <div className="card" style={{ padding: 18, marginBottom: 20 }}>
        <h3>New leave request</h3>
        <div className="kgrid">
          <Field label="From" id="leave-from">
            <input
              id="leave-from"
              className="input"
              type="date"
              value={form.start_day}
              onChange={set('start_day')}
            />
          </Field>
          <Field label="Through" id="leave-through">
            <input
              id="leave-through"
              className="input"
              type="date"
              min={form.start_day}
              value={form.end_day}
              onChange={set('end_day')}
            />
          </Field>
          <Field label="Type" id="leave-type">
            <select
              id="leave-type"
              className="select"
              value={form.leave_type}
              onChange={set('leave_type')}
            >
              {types.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Reason" id="leave-reason">
          <textarea
            id="leave-reason"
            className="input"
            rows="3"
            maxLength="1000"
            value={form.reason}
            onChange={set('reason')}
          />
        </Field>
        <p className="muted">
          The request covers every calendar day from the first date through the last date.
        </p>
        <button
          className="btn sun"
          disabled={busy || !form.reason.trim() || !form.start_day || form.end_day < form.start_day}
          onClick={submit}
        >
          <Icon name="calendar" />
          Request leave
        </button>
      </div>
      <div className="card">
        <div className="card-h">
          <h3>My requests</h3>
          <span className="muted">{rows?.length || 0}</span>
        </div>
        {!rows ? (
          <Loading />
        ) : !rows.length ? (
          <Empty icon="calendar" title="No leave requests yet" />
        ) : (
          <div className="list">
            {rows.map((row) => (
              <div key={row.id} className="lrow" style={{ flexWrap: 'wrap', gap: 8 }}>
                <Icon name="calendar" />
                <div style={{ flex: 1, minWidth: 180 }}>
                  <b>
                    {date(row.start_day)} – {date(row.end_day)}
                  </b>
                  <small className="muted">
                    {types.find(([key]) => key === row.leave_type)?.[1]} · {row.reason}
                  </small>
                  {row.decision_note && (
                    <small className="muted">Admin note: {row.decision_note}</small>
                  )}
                </div>
                <Pill s={row.status} label={row.status} />
                {row.status === 'pending' && (
                  <button className="btn sm ghost" disabled={busy} onClick={() => cancel(row)}>
                    Cancel
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
