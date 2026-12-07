import React, { useState } from 'react';
import { api } from '../api/index.js';
import { Icon, Avatar, Pill, Modal, Field, Seg, useLoad, Loading, Empty } from '../components/ui.jsx';
import { inr, phone, ago } from '../lib/format.js';

const TABS = [['sales', 'Sales teams'], ['broker', 'Broker teams'], ['maintenance', 'Maintenance teams'], ['admin', 'Admin teams'], ['customer', 'Home owners']];
const rule = value => !value?.value ? '—' : value.type === 'flat' ? `${inr(value.value)} per home` : `${value.value}% of deal`;

export default function Team({ say }) {
  const [tab, setTab] = useState('sales');
  const [rows, reloadPeople] = useLoad(() => api.get('/api/team'), []);
  const [teams, reloadTeams] = useLoad(() => api.get('/api/teams'), []);
  const [selectedTeam, setSelectedTeam] = useState(null);
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [edit, setEdit] = useState(null);
  const [created, setCreated] = useState(null);
  if (!rows || !teams) return <div className="page"><Loading /></div>;

  const roleTeams = teams.filter(team => team.role === tab);
  const currentTeam = roleTeams.find(team => team.id === selectedTeam);
  const members = rows.filter(user => user.role === tab && (tab === 'customer' || user.team_id === currentTeam?.id));
  const reset = async user => { try { const result = await api.post(`/api/team/${user.id}/reset-password`); setCreated({ ...user, temp_password: result.temp_password, reset: true }); } catch (error) { say(error.message); } };
  const toggle = async user => { try { await api.patch(`/api/team/${user.id}`, { active: !user.active }); say(user.active ? `${user.name} deactivated` : `${user.name} activated`); reloadPeople(); } catch (error) { say(error.message); } };

  return <div className="page wide">
    <div className="pagehead"><div style={{ flex: 1 }}><h2>Team</h2><p>Create a team first, then add people inside it. Open a team to manage its members.</p></div>
      {tab !== 'customer' && <button className="btn sun" onClick={() => setCreatingTeam(true)}><Icon name="plus" />Create team</button>}</div>
    <div className="invbar"><Seg value={tab} onChange={value => { setTab(value); setSelectedTeam(null); }} label="Role" options={TABS.map(([key, label]) => [key, `${label} · ${rows.filter(user => user.role === key).length}`])} /></div>
    {tab !== 'customer' && <>
      {roleTeams.length === 0 ? <Empty icon="users" title="No teams yet" /> : <div className="kgrid" aria-label="Teams">{roleTeams.map(team =>
        <button type="button" key={team.id} className="card" aria-pressed={selectedTeam === team.id} onClick={() => setSelectedTeam(team.id)} style={{ padding: 18, textAlign: 'left', cursor: 'pointer', border: selectedTeam === team.id ? '2px solid var(--ink)' : undefined }}>
          <b>{team.name}</b><div className="muted" style={{ marginTop: 6 }}>{team.member_count} {team.member_count === 1 ? 'member' : 'members'}</div>
        </button>)}</div>}
      {currentTeam && <div className="pagehead" style={{ marginTop: 20 }}><div style={{ flex: 1 }}><h3>{currentTeam.name}</h3><p>{members.length} {members.length === 1 ? 'member' : 'members'}</p></div>
        <button className="btn sun" onClick={() => setEdit({ role: tab, team_id: currentTeam.id })}><Icon name="userPlus" />Add person</button></div>}
    </>}
    {(tab === 'customer' || currentTeam) && (members.length === 0 ? <Empty icon="users" title="Nobody here yet" /> : <div className="card tablewrap"><table>
      <thead><tr><th>Name</th><th>Contact</th>
        {tab === 'sales' && <><th>Salary</th><th>Incentive</th><th>Target</th><th>Status</th><th>AI twin</th><th>Open leads</th></>}
        {tab === 'broker' && <><th>Firm</th><th>RERA no.</th><th>Commission</th></>}
        {tab === 'maintenance' && <th>Handles</th>}
        <th>Sold</th><th>Last login</th><th /></tr></thead>
      <tbody>{members.map(user => <tr key={user.id} style={{ opacity: user.active ? 1 : 0.5 }}>
        <td><div className="who"><Avatar name={user.name} size="sm" /><div><b>{user.name}</b>{!user.active && <div className="muted" style={{ fontSize: 12 }}>Deactivated</div>}</div></div></td>
        <td><div style={{ fontSize: 13 }}>{user.email}</div><div className="muted mono" style={{ fontSize: 12 }}>{phone(user.phone)}{user.whatsapp ? ` · WA ${user.whatsapp}` : ''}</div></td>
        {tab === 'sales' && <><td className="num">{inr(user.profile.salary)}</td><td>{rule(user.profile.incentive)}</td><td className="num">{user.profile.target_units ?? '—'}/mo</td>
          <td><Pill s={user.profile.availability || 'available'} label={(user.profile.availability || 'available')[0].toUpperCase() + (user.profile.availability || 'available').slice(1)} /></td>
          <td>{({ off: 'Off', away: 'Covers when away', always: 'Always on' })[user.profile.ai_twin?.mode || 'away']}</td><td className="num">{user.open_leads}</td></>}
        {tab === 'broker' && <><td>{user.profile.firm || '—'}</td><td className="mono" style={{ fontSize: 12 }}>{user.profile.rera_agent_no || '—'}</td><td>{rule(user.profile.commission)}</td></>}
        {tab === 'maintenance' && <td>{(user.profile.skills || []).join(', ') || '—'}</td>}
        <td className="num">{user.units_sold || '—'}</td><td className="time">{user.last_login ? ago(user.last_login) + ' ago' : 'never'}</td>
        <td style={{ whiteSpace: 'nowrap' }}>{tab !== 'customer' && <button className="btn sm" onClick={() => setEdit(user)}><Icon name="edit" />Edit & history</button>}
          <button className="btn sm ghost" onClick={() => reset(user)}>Reset password</button><button className="btn sm ghost" onClick={() => toggle(user)}>{user.active ? 'Deactivate' : 'Activate'}</button></td>
      </tr>)}</tbody>
    </table></div>)}
    {creatingTeam && <CreateTeamModal role={tab} say={say} onClose={() => setCreatingTeam(false)} onDone={async team => { setCreatingTeam(false); await reloadTeams(); setSelectedTeam(team.id); say(`${team.name} created`); }} />}
    {edit && <MemberModal user={edit} teams={roleTeams} say={say} onClose={() => setEdit(null)} onDone={result => { setEdit(null); reloadPeople(); reloadTeams(); if (result?.temp_password) setCreated(result); }} />}
    {created && <Modal title={created.reset ? 'New password' : 'Login created'} onClose={() => setCreated(null)} footer={<button className="btn sun" onClick={() => setCreated(null)}>Done</button>}>
      <p style={{ margin: 0 }}>Share these with <b>{created.name}</b> privately. They must change this temporary password when they first sign in.</p>
      <div className="sharebox"><span>Email <b className="mono">{created.email}</b></span><span>Password <b className="mono">{created.temp_password}</b></span></div>
    </Modal>}
  </div>;
}

function CreateTeamModal({ role, say, onClose, onDone }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { await onDone(await api.post('/api/teams', { role, name: name.trim() })); } catch (error) { say(error.message); setBusy(false); } };
  return <Modal title="Create team" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn sun" disabled={!name.trim() || busy} onClick={save}>Create team</button></>}>
    <Field label="Team name" id="team-name"><input id="team-name" className="input" autoFocus value={name} onChange={event => setName(event.target.value)} placeholder={role === 'broker' ? 'Broker Team - Jaipur' : 'Sales Team A'} /></Field>
  </Modal>;
}

function historyValue(field, value) {
  if (value == null) return 'not set';
  if (field === 'salary') return inr(value);
  if (field === 'target_units') return `${value} homes/month`;
  return value.type === 'flat' ? `${inr(value.value)} per home` : `${value.value}% of deal`;
}

function MemberHistory({ userId }) {
  const [history, , error] = useLoad(() => api.get(`/api/team/${userId}/history`), [userId]);
  return <section style={{ marginTop: 20 }} aria-label="Change history"><div className="eyebrow">History</div>
    {error ? <p className="muted">{error}</p> : !history ? <Loading /> : history.length === 0 ? <p className="muted">No salary, incentive, commission or target changes yet.</p> : <div className="list">{history.map(entry => <div className="lrow" key={entry.id} style={{ display: 'block' }}><b>{({ salary: 'Salary', incentive: 'Incentive', commission: 'Commission', target_units: 'Monthly target' })[entry.field]}</b> was {historyValue(entry.field, entry.old_value)}. On {new Date(entry.changed_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} changed to {historyValue(entry.field, entry.new_value)} by {entry.changed_by_name}.</div>)}</div>}
  </section>;
}

function MemberModal({ user, teams, say, onClose, onDone }) {
  const isNew = !user.id;
  const profile = user.profile || {};
  const [form, setForm] = useState({
    team_id: user.team_id || '', name: user.name || '', email: user.email || '', phone: user.phone || '',
    salary: profile.salary ?? 25000, target_units: profile.target_units ?? 2,
    inc_type: profile.incentive?.type || 'percent', inc_value: profile.incentive?.value ?? 0.25,
    firm: profile.firm || '', rera_agent_no: profile.rera_agent_no || '',
    com_type: profile.commission?.type || 'percent', com_value: profile.commission?.value ?? 2,
    skills: (profile.skills || []).join(', '),
  });
  const set = key => event => setForm(value => ({ ...value, [key]: event.target.value }));
  const role = user.role;
  const changedProfile = role === 'sales' ? { salary: Number(form.salary), target_units: Number(form.target_units), incentive: { type: form.inc_type, value: Number(form.inc_value) } }
    : role === 'broker' ? { firm: form.firm, rera_agent_no: form.rera_agent_no, commission: { type: form.com_type, value: Number(form.com_value) } }
      : role === 'maintenance' ? { skills: form.skills.split(',').map(value => value.trim()).filter(Boolean) } : {};
  const save = async () => {
    try {
      const body = { team_id: form.team_id, name: form.name, email: form.email, phone: form.phone, profile: changedProfile };
      const result = isNew ? await api.post('/api/team', { ...body, role }) : await api.patch(`/api/team/${user.id}`, body);
      say(isNew ? `${form.name} added` : 'Saved'); onDone(result);
    } catch (error) { say(error.message); }
  };
  return <Modal title={isNew ? `Add ${role === 'sales' ? 'sales agent' : role}` : `Edit ${user.name}`} onClose={onClose} wide footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn sun" disabled={!form.name || !form.email || !form.team_id} onClick={save}>{isNew ? 'Create login' : 'Save'}</button></>}>
    <Field label="Team" id="tm-team"><select id="tm-team" className="select" value={form.team_id} onChange={set('team_id')}><option value="">Choose a team</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select></Field>
    <div className="kgrid">
      <Field label="Full name" id="tm-n"><input id="tm-n" className="input" value={form.name} onChange={set('name')} /></Field>
      <Field label="Email (login)" id="tm-e"><input id="tm-e" type="email" className="input" value={form.email} onChange={set('email')} /></Field>
      <Field label="Mobile / WhatsApp" id="tm-p"><input id="tm-p" className="input" value={form.phone} onChange={set('phone')} /></Field>
    </div>
    {role === 'sales' && <><div className="eyebrow">Salary & incentive</div><div className="kgrid">
      <Field label="Fixed salary per month (₹)" id="tm-s"><input id="tm-s" className="input" type="number" min="0" value={form.salary} onChange={set('salary')} /></Field>
      <Field label="Monthly target (homes)" id="tm-t"><input id="tm-t" className="input" type="number" min="0" step="1" value={form.target_units} onChange={set('target_units')} /></Field>
      <Field label="Incentive" id="tm-it"><div style={{ display: 'flex', gap: 6 }}><select id="tm-it" className="select" style={{ width: 150 }} value={form.inc_type} onChange={set('inc_type')}><option value="percent">% of deal</option><option value="flat">₹ per home</option></select><input aria-label="Incentive value" className="input" type="number" min="0" step="any" value={form.inc_value} onChange={set('inc_value')} /></div></Field>
    </div><p className="hint" style={{ margin: 0 }}>Incentives are created automatically on every booking.</p></>}
    {role === 'broker' && <><div className="eyebrow">Channel partner details</div><div className="kgrid">
      <Field label="Firm name" id="tm-f"><input id="tm-f" className="input" value={form.firm} onChange={set('firm')} /></Field>
      <Field label="RERA agent no." id="tm-r"><input id="tm-r" className="input" value={form.rera_agent_no} onChange={set('rera_agent_no')} /></Field>
      <Field label="Commission" id="tm-ct"><div style={{ display: 'flex', gap: 6 }}><select id="tm-ct" className="select" style={{ width: 150 }} value={form.com_type} onChange={set('com_type')}><option value="percent">% of deal</option><option value="flat">₹ per home</option></select><input aria-label="Commission value" className="input" type="number" min="0" step="any" value={form.com_value} onChange={set('com_value')} /></div></Field>
    </div></>}
    {role === 'maintenance' && <Field label="Handles (comma separated)" id="tm-sk" hint="e.g. plumbing, seepage, electrical"><input id="tm-sk" className="input" value={form.skills} onChange={set('skills')} /></Field>}
    {isNew && <div className="note">A temporary password is generated. You will see it once, and the user must change it on first sign-in.</div>}
    {!isNew && <MemberHistory userId={user.id} />}
  </Modal>;
}
