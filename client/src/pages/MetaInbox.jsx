import React, { useEffect, useState } from 'react';
import { api } from '../api/index.js';
import { Avatar, Empty, Icon, Loading } from '../components/ui.jsx';
import { ago } from '../lib/format.js';

export default function MetaInbox({ me, say, go }) {
  const [items, setItems] = useState(null);
  const [active, setActive] = useState('');
  const [thread, setThread] = useState(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState('');
  const [threadError, setThreadError] = useState('');
  const refresh = async () => {
    try {
      const rows = await api.get('/api/meta-inbox');
      setItems(rows);
      setListError('');
      setActive((current) => current || rows[0]?.id || '');
    } catch (error) {
      setListError(error.message);
    }
  };
  const loadThread = async (id) => {
    if (!id) {
      setThread(null);
      return;
    }
    try {
      setThread(await api.get(`/api/meta-inbox/${id}`));
      setThreadError('');
    } catch (error) {
      setThreadError(error.message);
    }
  };
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    loadThread(active);
    const timer = active ? setInterval(() => loadThread(active), 8000) : null;
    return () => timer && clearInterval(timer);
  }, [active]);
  const send = async (event) => {
    event.preventDefault();
    const text = reply.trim();
    if (!text || busy || !active) return;
    setBusy(true);
    try {
      await api.post(`/api/meta-inbox/${active}/messages`, { text });
      setReply('');
      await loadThread(active);
      await refresh();
    } catch (error) {
      say(error.message);
    }
    setBusy(false);
  };
  if (!items)
    return (
      <div className="page">
        <Loading error={listError} onRetry={refresh} />
      </div>
    );
  return (
    <div className="inbox chatgrid">
      <aside className="ilist" aria-label="Meta messages">
        <div className="ilist-h">
          <b>Messenger &amp; Instagram</b>
          <span className="muted" style={{ fontSize: 12, display: 'block' }}>
            Conversations are linked to assigned leads
          </span>
        </div>
        <div className="convs">
          {!items.length && (
            <Empty icon="chat" title="No Meta messages yet">
              New Facebook Page and Instagram messages appear here after the Meta webhook is
              configured.
            </Empty>
          )}
          {items.map((item) => (
            <button
              key={item.id}
              className="conv"
              aria-selected={item.id === active}
              onClick={() => setActive(item.id)}
            >
              <Avatar name={item.name} />
              <div style={{ minWidth: 0 }}>
                <div className="n">
                  {item.name || 'Meta contact'} <span className="pill cold">{item.platform}</span>
                </div>
                <div className="p">
                  {item.last_sender === 'agent' ? 'You: ' : ''}
                  {item.last_body || 'Conversation opened'}
                </div>
              </div>
              <div className="r">
                <span className="time">{item.last_at ? ago(item.last_at) : ''}</span>
                {me.user.role === 'admin' && (
                  <span className="muted" style={{ fontSize: 11 }}>
                    {item.agent || 'Unassigned'}
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      </aside>
      {!active ? (
        <section className="ichat" />
      ) : !thread || thread.id !== active ? (
        <section className="ichat">
          <Loading error={threadError} onRetry={() => loadThread(active)} />
        </section>
      ) : (
        <section className="ichat">
          <header className="ithread-h">
            <Avatar name={thread.name} />
            <div style={{ flex: 1 }}>
              <b>{thread.name || 'Meta contact'}</b>
              <div className="muted">
                {thread.platform === 'instagram' ? 'Instagram DM' : 'Facebook Messenger'} ·{' '}
                {thread.page_name || 'Connected Page'}
              </div>
            </div>
            <span className="pill cold">{thread.stage?.replaceAll('_', ' ')}</span>
            <button className="btn sm" onClick={() => go(`leads/${thread.lead_id}`)}>
              Open lead
            </button>
          </header>
          <div className="msgs">
            {thread.messages.map((message) => (
              <div
                key={message.id}
                className={'msg ' + (message.sender === 'customer' ? 'in' : 'out')}
              >
                <div className="bubble">
                  {message.body}
                  {message.delivery_status && message.sender === 'agent' && (
                    <small className="delivery"> · {message.delivery_status}</small>
                  )}
                  {message.delivery_error && (
                    <small className="delivery"> · {message.delivery_error}</small>
                  )}
                </div>
                <time>{ago(message.created_at)}</time>
              </div>
            ))}
          </div>
          <form className="sendrow" onSubmit={send}>
            <input
              className="input"
              aria-label="Reply to Meta message"
              placeholder="Reply on Meta…"
              maxLength={2000}
              value={reply}
              onChange={(event) => setReply(event.target.value)}
            />
            <button className="btn ink" disabled={busy || !reply.trim()}>
              <Icon name="send" />
              {busy ? 'Sending…' : 'Send'}
            </button>
          </form>
          <p className="hint" style={{ padding: '0 16px' }}>
            Replies are available during Meta’s 24-hour messaging window. AI replies are not enabled
            for these conversations.
          </p>
        </section>
      )}
    </div>
  );
}
