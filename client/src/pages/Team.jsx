import React, { useState } from 'react';
import { api } from '../api/index.js';
import {
  Icon,
  Avatar,
  Pill,
  Modal,
  Field,
  Seg,
  useLoad,
  Loading,
  Empty,
} from '../components/ui.jsx';
import { inr, phone, ago, date } from '../lib/format.js';

const TABS = [
  ['sales', 'Sales teams'],
  ['broker', 'Broker teams'],
  ['maintenance', 'Maintenance teams'],
  ['staff', 'Office teams'],
  ['admin', 'Admin teams'],
  ['customer', 'Home owners'],
];
const rule = (value) =>
  !value?.value
    ? '—'
    : value.type === 'flat'
      ? `${inr(value.value)} per home`
      : `${value.value}% of deal`;

export default function Team({ me, say, go }) {
  const [tab, setTab] = useState('sales');
  const [rows, reloadPeople] = useLoad(() => api.get('/api/team'), []);
  const [teams, reloadTeams] = useLoad(() => api.get('/api/teams'), []);
  const [projects] = useLoad(() => api.get('/api/projects'), []);
  const [selectedTeam, setSelectedTeam] = useState(null);
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [edit, setEdit] = useState(null);
  const [editOwner, setEditOwner] = useState(null);
  const [accessUser, setAccessUser] = useState(null);
  const [created, setCreated] = useState(null);
  if (!rows || !teams)
    return (
      <div className="page">
        <Loading />
      </div>
    );

  const roleTeams = teams.filter((team) => team.role === tab);
  const currentTeam = roleTeams.find((team) => team.id === selectedTeam);
  const members = rows.filter(
    (user) => user.role === tab && (tab === 'customer' || user.team_id === currentTeam?.id),
  );
  const reset = async (user) => {
    try {
      const result = await api.post(`/api/team/${user.id}/reset-password`);
      setCreated({ ...user, temp_password: result.temp_password, reset: true });
    } catch (error) {
      say(error.message);
    }
  };
  const toggle = async (user) => {
    try {
      await api.patch(`/api/team/${user.id}`, { active: !user.active });
      say(user.active ? `${user.name} deactivated` : `${user.name} activated`);
      reloadPeople();
    } catch (error) {
      say(error.message);
    }
  };

  return (
    <div className="page wide">
      <div className="pagehead">
        <div style={{ flex: 1 }}>
          <h2>Team</h2>
          <p>
            {tab === 'customer'
              ? 'Manage home owner logins and linked flats.'
              : 'Create a team first, then add people inside it. Open a team to manage its members.'}
          </p>
        </div>
        {tab !== 'customer' && (
          <button className="btn sun" onClick={() => setCreatingTeam(true)}>
            <Icon name="plus" />
            Create team
          </button>
        )}
        {tab === 'customer' && me?.user?.role === 'admin' && (
          <button className="btn sun" onClick={() => setEditOwner({ role: 'customer' })}>
            <Icon name="userPlus" />
            Add home owner
          </button>
        )}
      </div>
      <div className="invbar">
        <Seg
          value={tab}
          onChange={(value) => {
            setTab(value);
            setSelectedTeam(null);
          }}
          label="Role"
          options={TABS.map(([key, label]) => [
            key,
            `${label} · ${rows.filter((user) => user.role === key).length}`,
          ])}
        />
      </div>
      {tab !== 'customer' && (
        <>
          {roleTeams.length === 0 ? (
            <Empty icon="users" title="No teams yet" />
          ) : (
            <div className="kgrid" aria-label="Teams">
              {roleTeams.map((team) => (
                <button
                  type="button"
                  key={team.id}
                  className="card"
                  aria-pressed={selectedTeam === team.id}
                  onClick={() => setSelectedTeam(team.id)}
                  style={{
                    padding: 18,
                    textAlign: 'left',
                    cursor: 'pointer',
                    border: selectedTeam === team.id ? '2px solid var(--ink)' : undefined,
                  }}
                >
                  <b>{team.name}</b>
                  <div className="muted" style={{ marginTop: 6 }}>
                    {team.member_count} {team.member_count === 1 ? 'member' : 'members'}
                  </div>
                </button>
              ))}
            </div>
          )}
          {currentTeam && (
            <div className="pagehead" style={{ marginTop: 20 }}>
              <div style={{ flex: 1 }}>
                <h3>{currentTeam.name}</h3>
                <p>
                  {members.length} {members.length === 1 ? 'member' : 'members'}
                </p>
              </div>
              <button
                className="btn sun"
                onClick={() => setEdit({ role: tab, team_id: currentTeam.id })}
              >
                <Icon name="userPlus" />
                Add person
              </button>
            </div>
          )}
        </>
      )}
      {(tab === 'customer' || currentTeam) &&
        (members.length === 0 ? (
          <Empty icon="users" title="Nobody here yet" />
        ) : (
          <div className="card tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Contact</th>
                  {tab === 'sales' && (
                    <>
                      <th>Salary</th>
                      <th>Incentive</th>
                      <th>Target</th>
                      <th>Status</th>
                      <th>AI twin</th>
                      <th>Open leads</th>
                    </>
                  )}
                  {tab === 'broker' && (
                    <>
                      <th>Firm</th>
                      <th>RERA no.</th>
                      <th>Commission</th>
                    </>
                  )}
                  {tab === 'maintenance' && <th>Handles</th>}
                  {tab === 'staff' && (
                    <>
                      <th>Department</th>
                      <th>Salary</th>
                    </>
                  )}
                  {tab === 'customer' && (
                    <>
                      <th>Project / flat</th>
                      <th>Possession date</th>
                      <th>Lead Number</th>
                      <th>Status</th>
                    </>
                  )}
                  {tab !== 'customer' && <th>Sold</th>}
                  <th>Last login</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {members.map((user) => (
                  <tr key={user.id} style={{ opacity: user.active ? 1 : 0.5 }}>
                    <td>
                      <div className="who">
                        <Avatar name={user.name} size="sm" />
                        <div>
                          <b>{user.name}</b>
                          {!user.active && (
                            <div className="muted" style={{ fontSize: 12 }}>
                              Deactivated
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div style={{ fontSize: 13 }}>{user.email}</div>
                      <div className="muted mono" style={{ fontSize: 12 }}>
                        {phone(user.phone)}
                        {user.whatsapp ? ` · WA ${user.whatsapp}` : ''}
                      </div>
                    </td>
                    {tab === 'sales' && (
                      <>
                        <td className="num">{inr(user.profile.salary)}</td>
                        <td>{rule(user.profile.incentive)}</td>
                        <td className="num">{user.profile.target_units ?? '—'}/mo</td>
                        <td>
                          <Pill
                            s={user.profile.availability || 'available'}
                            label={
                              (user.profile.availability || 'available')[0].toUpperCase() +
                              (user.profile.availability || 'available').slice(1)
                            }
                          />
                        </td>
                        <td>
                          {
                            { off: 'Off', away: 'Covers when away', always: 'Always on' }[
                              user.profile.ai_twin?.mode || 'away'
                            ]
                          }
                        </td>
                        <td className="num">{user.open_leads}</td>
                      </>
                    )}
                    {tab === 'broker' && (
                      <>
                        <td>{user.profile.firm || '—'}</td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {user.profile.rera_agent_no || '—'}
                        </td>
                        <td>{rule(user.profile.commission)}</td>
                      </>
                    )}
                    {tab === 'maintenance' && (
                      <td>{(user.profile.skills || []).join(', ') || '—'}</td>
                    )}
                    {tab === 'staff' && (
                      <>
                        <td>{user.profile.department || 'Office'}</td>
                        <td className="num">{inr(user.profile.salary || 0)}</td>
                      </>
                    )}
                    {tab === 'customer' && (
                      <>
                        <td>
                          {user.properties?.length ? (
                            <>
                              {user.properties[0].project_name} · {user.properties[0].unit_no}
                              {user.properties.length > 1
                                ? ` · +${user.properties.length - 1} more`
                                : ''}
                            </>
                          ) : (
                            'No flat linked'
                          )}
                        </td>
                        <td>
                          {user.properties?.[0]?.possession_date
                            ? date(user.properties[0].possession_date)
                            : '—'}
                        </td>
                        <td className="mono">{user.properties?.[0]?.lead_number || '—'}</td>
                        <td>
                          <Pill
                            s={user.active ? 'active' : 'inactive'}
                            label={user.active ? 'Active' : 'Inactive'}
                          />
                        </td>
                      </>
                    )}
                    {tab !== 'customer' && <td className="num">{user.units_sold || '—'}</td>}
                    <td className="time">
                      {user.last_login ? ago(user.last_login) + ' ago' : 'never'}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {tab === 'customer' &&
                        user.properties?.map((property) => (
                          <button
                            key={property.booking_id}
                            className="btn sm ghost"
                            onClick={() => go('bookings/' + property.booking_id)}
                          >
                            {property.unit_no} checklist
                          </button>
                        ))}
                      {tab !== 'customer' ? (
                        <button className="btn sm" onClick={() => setEdit(user)}>
                          <Icon name="edit" />
                          Edit & history
                        </button>
                      ) : (
                        <button className="btn sm" onClick={() => setEditOwner(user)}>
                          <Icon name="edit" />
                          Edit
                        </button>
                      )}
                      {tab !== 'customer' && (
                        <button className="btn sm ghost" onClick={() => setAccessUser(user)}>
                          Module access
                        </button>
                      )}
                      <button className="btn sm ghost" onClick={() => reset(user)}>
                        Reset password
                      </button>
                      <button className="btn sm ghost" onClick={() => toggle(user)}>
                        {user.active ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      {creatingTeam && (
        <CreateTeamModal
          role={tab}
          say={say}
          onClose={() => setCreatingTeam(false)}
          onDone={async (team) => {
            setCreatingTeam(false);
            await reloadTeams();
            setSelectedTeam(team.id);
            say(`${team.name} created`);
          }}
        />
      )}
      {edit && (
        <MemberModal
          user={edit}
          teams={roleTeams}
          say={say}
          onClose={() => setEdit(null)}
          onDone={(result) => {
            setEdit(null);
            reloadPeople();
            reloadTeams();
            if (result?.temp_password) setCreated(result);
          }}
        />
      )}
      {editOwner && (
        <HomeOwnerModal
          user={editOwner}
          projects={projects || []}
          say={say}
          onClose={() => setEditOwner(null)}
          onDone={(result) => {
            setEditOwner(null);
            reloadPeople();
            if (result?.temp_password) setCreated(result);
          }}
        />
      )}
      {accessUser && (
        <ModuleAccessModal
          user={accessUser}
          say={say}
          onClose={() => setAccessUser(null)}
          onSaved={() => {
            setAccessUser(null);
            reloadPeople();
          }}
        />
      )}
      {created && (
        <Modal
          title={created.reset ? 'New password' : 'Login created'}
          onClose={() => setCreated(null)}
          footer={
            <button className="btn sun" onClick={() => setCreated(null)}>
              Done
            </button>
          }
        >
          <p style={{ margin: 0 }}>
            Share these with <b>{created.name}</b> privately. They must change this temporary
            password when they first sign in.
          </p>
          <div className="sharebox">
            <span>
              Email <b className="mono">{created.email}</b>
            </span>
            <span>
              Password <b className="mono">{created.temp_password}</b>
            </span>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ModuleAccessModal({ user, say, onClose, onSaved }) {
  const [access, setAccess] = useState({
    hr: !!user.profile?.module_access?.hr,
    finance: !!user.profile?.module_access?.finance,
  });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/team/${user.id}/module-access`, access);
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Module access · ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn sun" disabled={busy} onClick={save}>
            Save access
          </button>
        </>
      }
    >
      <p className="muted">
        Admin keeps access to both modules. Granted staff can view records; only admin can change
        them.
      </p>
      <label style={{ display: 'block', margin: '12px 0' }}>
        <input
          type="checkbox"
          checked={access.hr}
          onChange={(event) => setAccess((current) => ({ ...current, hr: event.target.checked }))}
        />{' '}
        HR &amp; Business (includes salaries)
      </label>
      <label style={{ display: 'block', margin: '12px 0' }}>
        <input
          type="checkbox"
          checked={access.finance}
          onChange={(event) =>
            setAccess((current) => ({ ...current, finance: event.target.checked }))
          }
        />{' '}
        Finance
      </label>
    </Modal>
  );
}

function CreateTeamModal({ role, say, onClose, onDone }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await onDone(await api.post('/api/teams', { role, name: name.trim() }));
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Create team"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn sun" disabled={!name.trim() || busy} onClick={save}>
            Create team
          </button>
        </>
      }
    >
      <Field label="Team name" id="team-name">
        <input
          id="team-name"
          className="input"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={role === 'broker' ? 'Broker Team - Jaipur' : 'Sales Team A'}
        />
      </Field>
    </Modal>
  );
}

function HomeOwnerModal({ user, projects, say, onClose, onDone }) {
  const isNew = !user.id;
  const properties = user.properties || [];
  const [bookingId, setBookingId] = useState(properties[0]?.booking_id || '');
  const selected = properties.find((property) => property.booking_id === bookingId);
  const canMove = isNew || selected?.booking_origin === 'home_owner';
  const [form, setForm] = useState({
    name: user.name || '',
    phone: user.phone || '',
    email: user.email || '',
    project_id: selected?.project_id || projects[0]?.id || '',
    unit_id: selected?.unit_id || '',
    possession_date: selected?.possession_date?.slice(0, 10) || '',
    lead_number: selected?.lead_number || '',
  });
  const [units] = useLoad(
    () =>
      form.project_id ? api.get(`/api/units?project_id=${form.project_id}`) : Promise.resolve([]),
    [form.project_id],
  );
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) =>
    setForm((current) => ({
      ...current,
      [key]: event.target.value,
      ...(key === 'project_id' ? { unit_id: '' } : {}),
    }));
  const chooseProperty = (event) => {
    const property = properties.find((item) => item.booking_id === event.target.value);
    setBookingId(property.booking_id);
    setForm((current) => ({
      ...current,
      project_id: property.project_id,
      unit_id: property.unit_id,
      possession_date: property.possession_date?.slice(0, 10) || '',
      lead_number: property.lead_number || '',
    }));
  };
  const save = async () => {
    setBusy(true);
    try {
      const result = isNew
        ? await api.post('/api/homeowners', form)
        : await api.patch(`/api/homeowners/${user.id}`, {
            name: form.name,
            phone: form.phone,
            email: form.email,
            ...(bookingId
              ? {
                  booking_id: bookingId,
                  possession_date: form.possession_date,
                  ...(canMove ? { project_id: form.project_id, unit_id: form.unit_id } : {}),
                }
              : {}),
          });
      say(isNew ? `${form.name} added as a home owner` : 'Home owner updated');
      onDone(result);
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={isNew ? 'Add home owner' : `Edit ${user.name}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn sun"
            disabled={
              busy ||
              !form.name.trim() ||
              !form.email.trim() ||
              !form.phone.trim() ||
              (bookingId && !form.possession_date) ||
              (canMove && (!form.project_id || !form.unit_id || (isNew && !form.possession_date)))
            }
            onClick={save}
          >
            {busy ? 'Saving…' : isNew ? 'Create home owner login' : 'Save changes'}
          </button>
        </>
      }
    >
      {properties.length > 1 && (
        <Field label="Property to edit" id="ho-property">
          <select id="ho-property" className="select" value={bookingId} onChange={chooseProperty}>
            {properties.map((property) => (
              <option key={property.booking_id} value={property.booking_id}>
                {property.project_name} · {property.unit_no}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div className="kgrid">
        <Field label="Full name" id="ho-name">
          <input id="ho-name" className="input" value={form.name} onChange={set('name')} />
        </Field>
        <Field label="Phone" id="ho-phone">
          <input
            id="ho-phone"
            className="input"
            inputMode="tel"
            value={form.phone}
            onChange={set('phone')}
          />
        </Field>
        <Field label="Email (login)" id="ho-email">
          <input
            id="ho-email"
            type="email"
            className="input"
            value={form.email}
            onChange={set('email')}
          />
        </Field>
        <Field label="Project" id="ho-project">
          <select
            id="ho-project"
            className="select"
            value={form.project_id}
            onChange={set('project_id')}
            disabled={!canMove}
          >
            <option value="">Choose project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Unit / flat number" id="ho-unit">
          <select
            id="ho-unit"
            className="select"
            value={form.unit_id}
            onChange={set('unit_id')}
            disabled={!canMove || !form.project_id}
          >
            <option value="">Choose flat</option>
            {(units || [])
              .filter((unit) => unit.project_id === form.project_id)
              .map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.unit_no} · {unit.status}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Possession date" id="ho-possession">
          <input
            id="ho-possession"
            type="date"
            className="input"
            value={form.possession_date}
            onChange={set('possession_date')}
            disabled={!isNew && !bookingId}
          />
        </Field>
      </div>
      {isNew ? (
        <>
          <Field
            label="Existing Lead Number (optional)"
            id="ho-lead"
            hint="Use the original Lead Number when this buyer was a lead. A unique phone match is linked automatically."
          >
            <input
              id="ho-lead"
              className="input mono"
              value={form.lead_number}
              onChange={set('lead_number')}
              placeholder="NIV-L-000123"
            />
          </Field>
          <p className="note">
            A temporary password is generated for a new login and shown once. If this email already
            belongs to a home owner, their existing login is used.
          </p>
        </>
      ) : (
        <p className="muted">
          Lead Number: <b className="mono">{form.lead_number || 'No flat linked'}</b>. To attach an
          existing login to another flat, use Add home owner with the same email.
        </p>
      )}
    </Modal>
  );
}

function historyValue(field, value) {
  if (value == null) return 'not set';
  if (field === 'salary') return inr(value);
  if (field === 'target_units') return `${value} homes/month`;
  return value.type === 'flat' ? `${inr(value.value)} per home` : `${value.value}% of deal`;
}

function MemberHistory({ userId }) {
  const [history, , error] = useLoad(() => api.get(`/api/team/${userId}/history`), [userId]);
  return (
    <section style={{ marginTop: 20 }} aria-label="Change history">
      <div className="eyebrow">History</div>
      {error ? (
        <p className="muted">{error}</p>
      ) : !history ? (
        <Loading />
      ) : history.length === 0 ? (
        <p className="muted">No salary, incentive, commission or target changes yet.</p>
      ) : (
        <div className="list">
          {history.map((entry) => (
            <div className="lrow" key={entry.id} style={{ display: 'block' }}>
              <b>
                {
                  {
                    salary: 'Salary',
                    incentive: 'Incentive',
                    commission: 'Commission',
                    target_units: 'Monthly target',
                  }[entry.field]
                }
              </b>{' '}
              was {historyValue(entry.field, entry.old_value)}. On{' '}
              {new Date(entry.changed_at).toLocaleString('en-IN', {
                dateStyle: 'medium',
                timeStyle: 'short',
              })}{' '}
              changed to {historyValue(entry.field, entry.new_value)} by {entry.changed_by_name}.
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function MemberModal({ user, teams, say, onClose, onDone }) {
  const isNew = !user.id;
  const profile = user.profile || {};
  const [form, setForm] = useState({
    team_id: user.team_id || '',
    name: user.name || '',
    email: user.email || '',
    phone: user.phone || '',
    salary: profile.salary ?? (user.role === 'sales' ? 25000 : 0),
    target_units: profile.target_units ?? 2,
    inc_type: profile.incentive?.type || 'percent',
    inc_value: profile.incentive?.value ?? 0.25,
    firm: profile.firm || '',
    rera_agent_no: profile.rera_agent_no || '',
    com_type: profile.commission?.type || 'percent',
    com_value: profile.commission?.value ?? 2,
    skills: (profile.skills || []).join(', '),
    department: profile.department || 'Office',
  });
  const set = (key) => (event) => setForm((value) => ({ ...value, [key]: event.target.value }));
  const role = user.role;
  const changedProfile =
    role === 'sales'
      ? {
          salary: Number(form.salary),
          target_units: Number(form.target_units),
          incentive: { type: form.inc_type, value: Number(form.inc_value) },
        }
      : role === 'broker'
        ? {
            salary: Number(form.salary),
            firm: form.firm,
            rera_agent_no: form.rera_agent_no,
            commission: { type: form.com_type, value: Number(form.com_value) },
          }
        : role === 'maintenance'
          ? {
              salary: Number(form.salary),
              skills: form.skills
                .split(',')
                .map((value) => value.trim())
                .filter(Boolean),
            }
          : role === 'staff'
            ? { salary: Number(form.salary), department: form.department }
            : { salary: Number(form.salary) };
  const save = async () => {
    try {
      const body = {
        team_id: form.team_id,
        name: form.name,
        email: form.email,
        phone: form.phone,
        profile: changedProfile,
      };
      const result = isNew
        ? await api.post('/api/team', { ...body, role })
        : await api.patch(`/api/team/${user.id}`, body);
      say(isNew ? `${form.name} added` : 'Saved');
      onDone(result);
    } catch (error) {
      say(error.message);
    }
  };
  return (
    <Modal
      title={isNew ? `Add ${role === 'sales' ? 'sales agent' : role}` : `Edit ${user.name}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn sun"
            disabled={!form.name || !form.email || !form.team_id}
            onClick={save}
          >
            {isNew ? 'Create login' : 'Save'}
          </button>
        </>
      }
    >
      <Field label="Team" id="tm-team">
        <select id="tm-team" className="select" value={form.team_id} onChange={set('team_id')}>
          <option value="">Choose a team</option>
          {teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="kgrid">
        <Field label="Full name" id="tm-n">
          <input id="tm-n" className="input" value={form.name} onChange={set('name')} />
        </Field>
        <Field label="Email (login)" id="tm-e">
          <input
            id="tm-e"
            type="email"
            className="input"
            value={form.email}
            onChange={set('email')}
          />
        </Field>
        <Field label="Mobile / WhatsApp" id="tm-p">
          <input id="tm-p" className="input" value={form.phone} onChange={set('phone')} />
        </Field>
      </div>
      {role === 'sales' && (
        <>
          <div className="eyebrow">Salary & incentive</div>
          <div className="kgrid">
            <Field label="Fixed salary per month (₹)" id="tm-s">
              <input
                id="tm-s"
                className="input"
                type="number"
                min="0"
                value={form.salary}
                onChange={set('salary')}
              />
            </Field>
            <Field label="Monthly target (homes)" id="tm-t">
              <input
                id="tm-t"
                className="input"
                type="number"
                min="0"
                step="1"
                value={form.target_units}
                onChange={set('target_units')}
              />
            </Field>
            <Field label="Incentive" id="tm-it">
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  id="tm-it"
                  className="select"
                  style={{ width: 150 }}
                  value={form.inc_type}
                  onChange={set('inc_type')}
                >
                  <option value="percent">% of deal</option>
                  <option value="flat">₹ per home</option>
                </select>
                <input
                  aria-label="Incentive value"
                  className="input"
                  type="number"
                  min="0"
                  step="any"
                  value={form.inc_value}
                  onChange={set('inc_value')}
                />
              </div>
            </Field>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Incentives are created automatically on every booking.
          </p>
        </>
      )}
      {role === 'broker' && (
        <>
          <div className="eyebrow">Channel partner details</div>
          <div className="kgrid">
            <Field label="Firm name" id="tm-f">
              <input id="tm-f" className="input" value={form.firm} onChange={set('firm')} />
            </Field>
            <Field label="RERA agent no." id="tm-r">
              <input
                id="tm-r"
                className="input"
                value={form.rera_agent_no}
                onChange={set('rera_agent_no')}
              />
            </Field>
            <Field label="Commission" id="tm-ct">
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  id="tm-ct"
                  className="select"
                  style={{ width: 150 }}
                  value={form.com_type}
                  onChange={set('com_type')}
                >
                  <option value="percent">% of deal</option>
                  <option value="flat">₹ per home</option>
                </select>
                <input
                  aria-label="Commission value"
                  className="input"
                  type="number"
                  min="0"
                  step="any"
                  value={form.com_value}
                  onChange={set('com_value')}
                />
              </div>
            </Field>
          </div>
        </>
      )}
      {role === 'maintenance' && (
        <Field
          label="Handles (comma separated)"
          id="tm-sk"
          hint="e.g. plumbing, seepage, electrical"
        >
          <input id="tm-sk" className="input" value={form.skills} onChange={set('skills')} />
        </Field>
      )}
      {role === 'staff' && (
        <Field label="Department" id="tm-dept" hint="For example Accounts, Office or Operations">
          <input
            id="tm-dept"
            className="input"
            value={form.department}
            onChange={set('department')}
          />
        </Field>
      )}
      {role !== 'sales' && (
        <Field label="Monthly salary (₹)" id="tm-other-salary">
          <input
            id="tm-other-salary"
            className="input"
            type="number"
            min="0"
            value={form.salary}
            onChange={set('salary')}
          />
        </Field>
      )}
      {isNew && (
        <div className="note">
          A temporary password is generated. You will see it once, and the user must change it on
          first sign-in.
        </div>
      )}
      {!isNew && <MemberHistory userId={user.id} />}
    </Modal>
  );
}
