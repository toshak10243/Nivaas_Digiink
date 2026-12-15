import React from 'react';
import { api } from '../api/index.js';
import { Icon, Avatar, Pill, useLoad, Loading, Empty } from '../components/ui.jsx';
import { inr, date, ago } from '../lib/format.js';

export default function BrokerWorkspace({ me, go }) {
  const [leads] = useLoad(() => api.get('/api/leads'), []);
  const [visits] = useLoad(() => api.get('/api/visits'), []);
  const [commissions] = useLoad(() => api.get('/api/commissions'), []);
  const [projects] = useLoad(() => api.get('/api/projects'), []);
  if (!leads || !visits || !commissions || !projects)
    return (
      <div className="page">
        <Loading />
      </div>
    );

  const upcoming = visits
    .filter(
      (visit) =>
        ['scheduled', 'confirmed'].includes(visit.status) &&
        new Date(visit.scheduled_at) >= new Date(),
    )
    .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at));
  const activeLeads = leads.filter((lead) => !['booked', 'lost'].includes(lead.stage));
  const totals = Object.fromEntries(
    ['pending', 'approved', 'paid'].map((status) => [
      status,
      commissions
        .filter((row) => row.status === status)
        .reduce((sum, row) => sum + Number(row.amount || 0), 0),
    ]),
  );
  const newest = [...leads]
    .sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at))
    .slice(0, 6);

  return (
    <div className="page wide">
      <div className="pagehead">
        <div style={{ flex: 1 }}>
          <h2>Broker workspace</h2>
          <p>
            Welcome, {me.user.name}. Register clients, share project information, and follow
            progress on your referrals.
          </p>
        </div>
        <button className="btn sun" onClick={() => go('leads')}>
          <Icon name="userPlus" />
          Register a client
        </button>
      </div>

      <section className="kpis" aria-label="Broker overview">
        <Metric
          label="My clients"
          value={leads.length}
          hint={`${activeLeads.length} active`}
          icon="users"
          onClick={() => go('leads')}
        />
        <Metric
          label="Upcoming site visits"
          value={upcoming.length}
          hint={upcoming[0] ? `Next ${date(upcoming[0].scheduled_at)}` : 'None scheduled'}
          icon="calendar"
          onClick={() => go('visits')}
        />
        <Metric
          label="Commission pending"
          value={inr(totals.pending)}
          hint={`${inr(totals.approved)} approved to pay`}
          icon="clock"
          onClick={() => go('earnings')}
        />
        <Metric
          label="Commission paid"
          value={inr(totals.paid)}
          hint="From completed bookings"
          icon="rupee"
          onClick={() => go('earnings')}
        />
      </section>

      <div className="kgrid" style={{ alignItems: 'start' }}>
        <section className="card">
          <div className="card-h">
            <Icon name="users" />
            <h3>Recently updated clients</h3>
            <button
              className="btn sm ghost"
              style={{ marginLeft: 'auto' }}
              onClick={() => go('leads')}
            >
              All clients <Icon name="arrow" />
            </button>
          </div>
          <div className="card-b" style={{ paddingTop: 8 }}>
            {newest.length === 0 ? (
              <Empty icon="users" title="No clients registered yet">
                Register a client to start tracking their enquiry.
              </Empty>
            ) : (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th>Project</th>
                      <th>Stage</th>
                      <th>Next visit</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {newest.map((lead) => (
                      <tr
                        key={lead.id}
                        onClick={() => go('leads/' + lead.id)}
                        style={{ cursor: 'pointer' }}
                      >
                        <td>
                          <div className="who">
                            <Avatar name={lead.name} size="sm" />
                            <div>
                              <b>{lead.name}</b>
                              <div className="muted" style={{ fontSize: 12 }}>
                                {lead.phone || 'Contact protected'}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>{lead.project_name || '—'}</td>
                        <td>
                          <Pill s={lead.stage} />
                        </td>
                        <td>{lead.next_visit ? date(lead.next_visit) : '—'}</td>
                        <td className="time">{ago(lead.updated_at || lead.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-h">
            <Icon name="calendar" />
            <h3>Upcoming site visits</h3>
            <button
              className="btn sm ghost"
              style={{ marginLeft: 'auto' }}
              onClick={() => go('visits')}
            >
              View all <Icon name="arrow" />
            </button>
          </div>
          <div className="card-b" style={{ paddingTop: 8 }}>
            {upcoming.length === 0 ? (
              <Empty icon="calendar" title="No upcoming visits">
                Scheduled visits for your clients will appear here.
              </Empty>
            ) : (
              upcoming.slice(0, 5).map((visit) => (
                <article
                  key={visit.id}
                  style={{
                    display: 'flex',
                    gap: 12,
                    alignItems: 'center',
                    padding: '12px 0',
                    borderBottom: '1px solid var(--line)',
                  }}
                >
                  <span className="project-metric-icon" style={{ flex: '0 0 42px' }}>
                    <Icon name="calendar" />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <b>{visit.lead_name || visit.name || 'Client visit'}</b>
                    <div className="muted" style={{ fontSize: 13 }}>
                      {visit.project_name || 'Project'}
                      {visit.unit_no ? ` · ${visit.unit_no}` : ''}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <b>{date(visit.scheduled_at)}</b>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {new Date(visit.scheduled_at).toLocaleTimeString('en-IN', {
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                </article>
              ))
            )}
          </div>
        </section>
      </div>

      <section className="card" style={{ marginTop: 16 }}>
        <div className="card-h">
          <Icon name="building" />
          <h3>Project materials</h3>
          <button
            className="btn sm ghost"
            style={{ marginLeft: 'auto' }}
            onClick={() => go('projects')}
          >
            Browse projects <Icon name="arrow" />
          </button>
        </div>
        <div className="card-b">
          <p className="muted" style={{ margin: '0 0 14px' }}>
            Open a project to view its photos, floor plans, pricing, and shareable buyer page.
          </p>
          <div className="invbar" style={{ margin: 0 }}>
            {projects.slice(0, 4).map((project) => (
              <button key={project.id} className="btn" onClick={() => go('projects/' + project.id)}>
                {project.name} <Icon name="arrow" />
              </button>
            ))}
            {!projects.length && (
              <span className="muted">No project materials have been added yet.</span>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function Metric({ label, value, hint, icon, onClick }) {
  return (
    <button
      className="card kpi"
      onClick={onClick}
      style={{ textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
    >
      <span className="eyebrow">
        <Icon name={icon} />
        {label}
      </span>
      <b className="num" style={{ fontSize: 25 }}>
        {value}
      </b>
      <span className="muted" style={{ fontSize: 12 }}>
        {hint}
      </span>
    </button>
  );
}
