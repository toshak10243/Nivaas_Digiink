import React, { useState } from 'react';
import { api } from '../api/index.js';
import { Modal, Icon, Loading, useLoad } from './ui.jsx';
import { dateTime } from '../lib/format.js';

const istDate = (value) =>
  value ? new Date(new Date(value).getTime() + 330 * 60_000).toISOString().slice(0, 10) : '';
const linkStatus = (row) =>
  row.disabled_at
    ? 'Disabled'
    : row.expires_at && new Date(row.expires_at) <= new Date()
      ? 'Expired'
      : 'Active';

export default function ShareActivity({ onClose, say, go }) {
  const [links, reload] = useLoad(() => api.get('/api/share'), []);
  const [edits, setEdits] = useState({});
  const [busy, setBusy] = useState('');
  const change = (id, value) => setEdits((current) => ({ ...current, [id]: value }));
  const update = async (row, body) => {
    setBusy(row.id);
    try {
      await api.patch(`/api/share/${row.id}`, body);
      await reload();
      say(body.disabled ? 'Link disabled' : 'Link expiry saved');
    } catch (error) {
      say(error.message);
    } finally {
      setBusy('');
    }
  };
  const groups = Object.values(
    (links || []).reduce((result, row) => {
      const key = row.lead_number || 'unlinked';
      (result[key] ||= {
        key,
        name: row.lead_name || 'Unlinked project and unit links',
        number: row.lead_number,
        links: [],
        opens: 0,
      }).links.push(row);
      result[key].opens += Number(row.views || 0);
      return result;
    }, {}),
  );
  return (
    <Modal
      title="Shared link activity"
      onClose={onClose}
      wide
      footer={
        <button className="btn sun" onClick={onClose}>
          Done
        </button>
      }
    >
      <p className="muted">
        New links expire after 30 days unless you change the date. Clearing the date removes expiry.
        Opens include repeat visits; previews are excluded. Older links retain their total and
        last-opened date, while individual times begin with this update.
      </p>
      {!links ? (
        <Loading />
      ) : !groups.length ? (
        <p className="muted">No shared links yet.</p>
      ) : (
        groups.map((group) => (
          <div className="card" key={group.key} style={{ marginBottom: 14 }}>
            <div className="card-h" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h3>{group.name}</h3>
                {group.number && (
                  <button
                    className="btn sm ghost"
                    onClick={() => {
                      onClose();
                      go(`leads/${group.number}`);
                    }}
                  >
                    {group.number} · Open lead
                  </button>
                )}
              </div>
              <b>
                {group.opens} open{group.opens === 1 ? '' : 's'}
              </b>
            </div>
            <div className="card-b">
              {group.links.map((row) => (
                <div key={row.id} className="note" style={{ marginBottom: 10 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <b>
                        {row.project_name}
                        {row.unit_no ? ` · ${row.unit_no}` : ' · Project link'}
                      </b>
                      <div className="muted">
                        {row.views} opens · Last opened{' '}
                        {row.last_viewed ? dateTime(row.last_viewed) : 'never'} · {linkStatus(row)}
                      </div>
                    </div>
                    <span className="mono">{row.token}</span>
                  </div>
                  {(row.recent_opens || []).length > 0 && (
                    <details style={{ marginTop: 8 }}>
                      <summary>Recent open times</summary>
                      <div className="muted" style={{ marginTop: 6 }}>
                        {row.recent_opens.map((time, index) => (
                          <div key={`${time}-${index}`}>{dateTime(time)}</div>
                        ))}
                      </div>
                    </details>
                  )}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'end',
                      gap: 8,
                      flexWrap: 'wrap',
                      marginTop: 10,
                    }}
                  >
                    <label>
                      Expires on{' '}
                      <input
                        className="input"
                        type="date"
                        disabled={!!row.disabled_at || busy === row.id}
                        value={edits[row.id] ?? istDate(row.expires_at)}
                        onChange={(event) => change(row.id, event.target.value)}
                      />
                    </label>
                    <button
                      className="btn sm"
                      disabled={!!row.disabled_at || busy === row.id}
                      onClick={() =>
                        update(row, {
                          expires_at: (edits[row.id] ?? istDate(row.expires_at)) || null,
                        })
                      }
                    >
                      Save expiry
                    </button>
                    {!row.disabled_at && (
                      <button
                        className="btn sm ghost"
                        disabled={busy === row.id}
                        onClick={() => update(row, { disabled: true })}
                      >
                        <Icon name="x" />
                        Disable link
                      </button>
                    )}
                    {row.disabled_at && (
                      <span className="muted">Disabled {dateTime(row.disabled_at)}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </Modal>
  );
}
