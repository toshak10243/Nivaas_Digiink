import React, { useState } from 'react';
import { api } from '../api/index.js';
import { Icon, Modal, Field, useLoad, Loading, Empty, Pill } from '../components/ui.jsx';
import { inr, date } from '../lib/format.js';

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const statusName = (status) =>
  ({
    paid: 'Paid',
    pending: 'Pending',
    overdue: 'Overdue',
    partial: 'Part paid',
    settled: 'Settled',
  })[status] || status;

export default function Finance({ me, say, customer = false }) {
  return customer ? <CustomerFinance say={say} /> : <BusinessFinance me={me} say={say} />;
}

function BusinessFinance({ me, say }) {
  const admin = me.user.role === 'admin';
  const [data, reload] = useLoad(() => api.get('/api/finance'), []);
  const [plans, reloadPlans] = useLoad(() => api.get('/api/finance/plans'), []);
  const [bookings, reloadBookings] = useLoad(() => api.get('/api/finance/bookings'), []);
  const [planOpen, setPlanOpen] = useState(false);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [selected, setSelected] = useState(null);
  const [login, setLogin] = useState(null);
  if (!data || !plans || !bookings)
    return (
      <div className="page">
        <Loading />
      </div>
    );
  const refresh = () => {
    reload();
    reloadPlans();
    reloadBookings();
  };
  const togglePlan = async (plan) => {
    try {
      await api.patch(`/api/finance/plans/${plan.id}`, { active: !plan.active });
      reloadPlans();
    } catch (error) {
      say(error.message);
    }
  };
  return (
    <div className="page wide">
      <div className="pagehead">
        <div style={{ flex: 1 }}>
          <h2>Finance</h2>
          <p>Builder-financed flats, EMI plans, collections and overdue accounts.</p>
        </div>
        {admin && (
          <>
            <button className="btn" onClick={() => setPlanOpen(true)}>
              <Icon name="plus" />
              Create EMI plan
            </button>
            <button className="btn sun" onClick={() => setRegisterOpen(true)}>
              <Icon name="userPlus" />
              Register customer
            </button>
          </>
        )}
      </div>
      <div className="kgrid" style={{ marginBottom: 20 }}>
        <div className="card" style={{ padding: 18 }}>
          <small className="muted">Total financed principal</small>
          <h2>{inr(data.summary.total_given)}</h2>
        </div>
        <div className="card" style={{ padding: 18 }}>
          <small className="muted">Total collected</small>
          <h2>{inr(data.summary.total_collected)}</h2>
        </div>
        <div className="card" style={{ padding: 18 }}>
          <small className="muted">EMIs pending</small>
          <h2>{inr(data.summary.total_pending)}</h2>
        </div>
      </div>
      <div className="note" style={{ marginBottom: 20 }}>
        EMI reminders appear in the app and are emailed when SMTP is configured. WhatsApp delivery
        needs approved EMI templates and customer opt-in.
      </div>
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-h">
          <h3>Overdue customers</h3>
          <span className="muted">{data.summary.overdue_customers.length}</span>
        </div>
        {data.summary.overdue_customers.length ? (
          <div className="list">
            {data.summary.overdue_customers.map((loan) => (
              <button className="lrow btnrow" key={loan.id} onClick={() => setSelected(loan.id)}>
                <Icon name="alert" />
                <div style={{ flex: 1 }}>
                  <b>{loan.applicant_name}</b>
                  <small className="muted">
                    {loan.unit_no} · {loan.project_name} · {loan.lead_number}
                  </small>
                </div>
                <span>
                  {loan.overdue_count} overdue · {inr(loan.pending)} pending
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="card-b muted">No overdue EMIs.</div>
        )}
      </div>
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-h">
          <h3>Customer loans</h3>
          <span className="muted">{data.loans.length}</span>
        </div>
        {data.loans.length ? (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Flat / Lead Number</th>
                  <th>Financed</th>
                  <th>Collected</th>
                  <th>Pending</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.loans.map((loan) => (
                  <tr key={loan.id}>
                    <td>
                      <b>{loan.applicant_name}</b>
                      <div className="muted">{loan.applicant_phone}</div>
                    </td>
                    <td>
                      {loan.unit_no} · {loan.project_name}
                      <div className="muted mono">{loan.lead_number}</div>
                    </td>
                    <td>{inr(loan.principal)}</td>
                    <td>{inr(loan.collected)}</td>
                    <td>{inr(loan.pending)}</td>
                    <td>
                      <Pill
                        s={loan.overdue_count ? 'overdue' : loan.status}
                        label={loan.overdue_count ? 'Overdue' : loan.status}
                      />
                    </td>
                    <td>
                      <button className="btn sm" onClick={() => setSelected(loan.id)}>
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon="receipt" title="No finance customers yet" />
        )}
      </div>
      <div className="card">
        <div className="card-h">
          <h3>EMI options</h3>
          <span className="muted">Flat interest on the original financed amount</span>
        </div>
        {plans.length ? (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Months</th>
                  <th>Annual interest</th>
                  <th>Down payment</th>
                  <th>Late fee</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {plans.map((plan) => (
                  <tr key={plan.id}>
                    <td>
                      <b>{plan.name}</b>
                    </td>
                    <td>{plan.months}</td>
                    <td>{plan.annual_rate}%</td>
                    <td>{plan.down_payment_pct}%</td>
                    <td>{inr(plan.late_fee_flat)}</td>
                    <td>{plan.active ? 'Active' : 'Inactive'}</td>
                    <td>
                      {admin && (
                        <button className="btn sm ghost" onClick={() => togglePlan(plan)}>
                          {plan.active ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="card-b muted">Create an EMI plan to register a financed sale.</div>
        )}
      </div>
      {admin && <ReminderReview say={say} />}
      {planOpen && (
        <PlanModal
          say={say}
          onClose={() => setPlanOpen(false)}
          onSaved={() => {
            setPlanOpen(false);
            refresh();
          }}
        />
      )}
      {registerOpen && (
        <RegisterModal
          bookings={bookings}
          plans={plans.filter((plan) => plan.active)}
          say={say}
          onClose={() => setRegisterOpen(false)}
          onSaved={(result) => {
            setRegisterOpen(false);
            refresh();
            if (result.customer_login) setLogin(result.customer_login);
            else setSelected(result.id);
          }}
        />
      )}
      {selected && (
        <LoanModal
          id={selected}
          admin={admin}
          say={say}
          onClose={() => {
            setSelected(null);
            reload();
          }}
        />
      )}
      {login && (
        <Modal
          title="Customer EMI login"
          onClose={() => setLogin(null)}
          footer={
            <button className="btn sun" onClick={() => setLogin(null)}>
              Done
            </button>
          }
        >
          <p>
            Share these details privately. The customer must change the temporary password on first
            sign in.
          </p>
          <div className="sharebox">
            <span>
              Email <b className="mono">{login.email}</b>
            </span>
            <span>
              Password <b className="mono">{login.temp_password}</b>
            </span>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ReminderReview({ say }) {
  const [rows, reload, error] = useLoad(() => api.get('/api/finance/reminders'), []);
  const [selected, setSelected] = useState(null);
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const review = async (action) => {
    setBusy(true);
    try {
      await api.post(`/api/finance/reminders/${selected.id}/review`, {
        action,
        note,
        provider_checked: checked,
      });
      setSelected(null);
      reload();
      say(
        action === 'retry'
          ? 'Reminder queued for the next scheduled run.'
          : 'Delivery marked as confirmed.',
      );
    } catch (err) {
      say(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <div className="card-h">
        <Icon name="bell" />
        <h3>Reminder delivery</h3>
        <button className="btn sm ghost" style={{ marginLeft: 'auto' }} onClick={reload}>
          Refresh
        </button>
      </div>
      {!rows ? (
        <Loading error={error} onRetry={reload} />
      ) : rows.length === 0 ? (
        <div className="card-b muted">No failed or uncertain reminders to review.</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Channel</th>
                <th>Status</th>
                <th>Details</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <b>{row.applicant_name}</b>
                    <div className="muted">{row.unit_no}</div>
                  </td>
                  <td>{row.channel}</td>
                  <td>
                    <span className="pill">{row.status}</span>
                  </td>
                  <td style={{ maxWidth: 360, whiteSpace: 'normal' }}>{row.error}</td>
                  <td>
                    <button
                      className="btn sm"
                      onClick={() => {
                        setSelected(row);
                        setNote('');
                        setChecked(false);
                      }}
                    >
                      Review
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected && (
        <Modal
          title="Review reminder delivery"
          onClose={() => !busy && setSelected(null)}
          footer={
            <>
              <button
                className="btn"
                disabled={busy || !note.trim() || (selected.status === 'uncertain' && !checked)}
                onClick={() => review('confirmed_sent')}
              >
                Mark delivered
              </button>
              <button
                className="btn sun"
                disabled={busy || !note.trim() || (selected.status === 'uncertain' && !checked)}
                onClick={() => review('retry')}
              >
                {busy ? 'Saving…' : 'Queue retry'}
              </button>
            </>
          }
        >
          <p>
            {selected.applicant_name} · {selected.unit_no} · {selected.channel}
          </p>
          <p className="muted">
            Check your provider’s delivery history. An interrupted send may already have reached the
            customer. A retry sends another reminder only if this installment is still eligible.
          </p>
          {selected.status === 'uncertain' && (
            <label className="checkrow">
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => setChecked(event.target.checked)}
              />
              I checked provider delivery history.
            </label>
          )}
          <Field label="Review note">
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={1000}
              placeholder="Record what you checked and why this action is needed"
            />
          </Field>
        </Modal>
      )}
    </section>
  );
}

function PlanModal({ say, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: '',
    months: 12,
    annual_rate: 12,
    down_payment_pct: 20,
    late_fee_flat: 0,
  });
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      await api.post('/api/finance/plans', form);
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Create EMI plan"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn sun" disabled={busy || !form.name.trim()} onClick={save}>
            Create plan
          </button>
        </>
      }
    >
      <Field label="Plan name" id="fi-plan-name">
        <input
          id="fi-plan-name"
          className="input"
          value={form.name}
          onChange={set('name')}
          placeholder="24-month builder finance"
        />
      </Field>
      <div className="kgrid">
        <Field label="Months" id="fi-months">
          <input
            id="fi-months"
            className="input"
            type="number"
            min="1"
            max="360"
            value={form.months}
            onChange={set('months')}
          />
        </Field>
        <Field label="Annual flat interest (%)" id="fi-rate">
          <input
            id="fi-rate"
            className="input"
            type="number"
            min="0"
            max="100"
            step="0.001"
            value={form.annual_rate}
            onChange={set('annual_rate')}
          />
        </Field>
        <Field label="Down payment (%)" id="fi-down">
          <input
            id="fi-down"
            className="input"
            type="number"
            min="0"
            max="99.999"
            step="0.001"
            value={form.down_payment_pct}
            onChange={set('down_payment_pct')}
          />
        </Field>
        <Field label="Flat late fee per overdue EMI (₹)" id="fi-fee">
          <input
            id="fi-fee"
            className="input"
            type="number"
            min="0"
            value={form.late_fee_flat}
            onChange={set('late_fee_flat')}
          />
        </Field>
      </div>
    </Modal>
  );
}

function RegisterModal({ bookings, plans, say, onClose, onSaved }) {
  const [form, setForm] = useState({
    booking_id: '',
    plan_id: plans[0]?.id || '',
    first_due_date: today(),
    name: '',
    phone: '',
    email: '',
    pan: '',
    aadhaar: '',
    address: '',
    monthly_income: '',
    bank_name: '',
    bank_account: '',
    bank_ifsc: '',
    whatsapp_consent: false,
  });
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) =>
    setForm((current) => ({
      ...current,
      [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value,
    }));
  const chooseBooking = (event) => {
    const booking = bookings.find((row) => row.id === event.target.value);
    setForm((current) => ({
      ...current,
      booking_id: event.target.value,
      name: booking?.customer_name || '',
      email: booking?.customer_email || '',
    }));
  };
  const save = async () => {
    setBusy(true);
    try {
      onSaved(await api.post('/api/finance/loans', form));
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Register finance customer"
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
              !form.booking_id ||
              !form.plan_id ||
              !form.name ||
              !form.phone ||
              !form.email ||
              !form.pan ||
              !form.aadhaar ||
              !form.address ||
              !form.monthly_income ||
              !form.bank_name ||
              !form.bank_account ||
              !form.bank_ifsc
            }
            onClick={save}
          >
            Create EMI schedule
          </button>
        </>
      }
    >
      {!bookings.length && (
        <p className="note">No eligible sale bookings are available. Book a flat first.</p>
      )}
      <div className="kgrid">
        <Field label="Booked flat" id="fi-booking">
          <select
            id="fi-booking"
            className="select"
            value={form.booking_id}
            onChange={chooseBooking}
          >
            <option value="">Choose a sale booking</option>
            {bookings.map((row) => (
              <option key={row.id} value={row.id}>
                {row.unit_no} · {row.project_name} · {row.lead_number} · {inr(row.deal_value)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="EMI plan" id="fi-plan">
          <select id="fi-plan" className="select" value={form.plan_id} onChange={set('plan_id')}>
            <option value="">Choose a plan</option>
            {plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name} · {plan.months} months · {plan.annual_rate}%
              </option>
            ))}
          </select>
        </Field>
        <Field label="First EMI date" id="fi-first">
          <input
            id="fi-first"
            className="input"
            type="date"
            value={form.first_due_date}
            onChange={set('first_due_date')}
          />
        </Field>
        <Field label="Customer name" id="fi-name">
          <input id="fi-name" className="input" value={form.name} onChange={set('name')} />
        </Field>
        <Field label="Phone" id="fi-phone">
          <input
            id="fi-phone"
            className="input"
            inputMode="tel"
            value={form.phone}
            onChange={set('phone')}
          />
        </Field>
        <Field label="Email (EMI login)" id="fi-email">
          <input
            id="fi-email"
            className="input"
            type="email"
            value={form.email}
            onChange={set('email')}
          />
        </Field>
        <Field label="PAN" id="fi-pan">
          <input
            id="fi-pan"
            className="input"
            value={form.pan}
            onChange={set('pan')}
            maxLength={10}
          />
        </Field>
        <Field label="Aadhaar number" id="fi-aadhaar">
          <input
            id="fi-aadhaar"
            className="input"
            inputMode="numeric"
            value={form.aadhaar}
            onChange={set('aadhaar')}
            maxLength={14}
          />
        </Field>
        <Field label="Monthly income (₹)" id="fi-income">
          <input
            id="fi-income"
            className="input"
            type="number"
            min="0"
            value={form.monthly_income}
            onChange={set('monthly_income')}
          />
        </Field>
        <Field label="Bank name" id="fi-bank">
          <input
            id="fi-bank"
            className="input"
            value={form.bank_name}
            onChange={set('bank_name')}
          />
        </Field>
        <Field label="Bank account number" id="fi-account">
          <input
            id="fi-account"
            className="input"
            inputMode="numeric"
            value={form.bank_account}
            onChange={set('bank_account')}
          />
        </Field>
        <Field label="IFSC" id="fi-ifsc">
          <input
            id="fi-ifsc"
            className="input"
            value={form.bank_ifsc}
            onChange={set('bank_ifsc')}
          />
        </Field>
      </div>
      <Field label="Residential address" id="fi-address">
        <textarea
          id="fi-address"
          className="input"
          rows="3"
          value={form.address}
          onChange={set('address')}
        />
      </Field>
      <label style={{ display: 'block', marginTop: 12 }}>
        <input type="checkbox" checked={form.whatsapp_consent} onChange={set('whatsapp_consent')} />{' '}
        Customer opted in to WhatsApp EMI reminders
      </label>
      <p className="muted">
        Identity and bank details are encrypted. The buyer's existing login is reused when linked to
        the booking.
      </p>
    </Modal>
  );
}

function LoanModal({ id, admin, say, onClose }) {
  const [loan, reload] = useLoad(() => api.get(`/api/finance/loans/${id}`), [id]);
  const [pay, setPay] = useState(null);
  const [advance, setAdvance] = useState(false);
  const [closing, setClosing] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [reversing, setReversing] = useState(null);
  const [category, setCategory] = useState('identity');
  const [paymentId, setPaymentId] = useState('');
  const [uploading, setUploading] = useState(false);
  if (!loan)
    return (
      <Modal title="Finance customer" onClose={onClose} wide>
        <Loading />
      </Modal>
    );
  const latestActiveReceipt = loan.ledger
    .filter((item) => !item.reversal_id)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || b.id.localeCompare(a.id))[0];
  const upload = async (event) => {
    const files = [...(event.target.files || [])];
    if (!files.length) return;
    const form = new FormData();
    form.append('category', category);
    if (paymentId) form.append('receipt_id', paymentId);
    files.forEach((file) => form.append('files', file));
    setUploading(true);
    try {
      await api.post(`/api/finance/loans/${id}/documents`, form);
      await reload();
      say('Finance documents uploaded');
    } catch (error) {
      say(error.message);
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  };
  return (
    <Modal
      title={`${loan.applicant_name} · ${loan.unit_no}`}
      onClose={onClose}
      wide
      footer={
        <button className="btn sun" onClick={onClose}>
          Done
        </button>
      }
    >
      <p className="muted">
        {loan.project_name} · Lead Number <b className="mono">{loan.lead_number}</b> ·{' '}
        {loan.plan_name}
      </p>
      <div className="specs three">
        <div>
          <span>Sale value</span>
          <b>{inr(loan.sale_value)}</b>
        </div>
        <div>
          <span>Down payment</span>
          <b>{inr(loan.down_payment)}</b>
        </div>
        <div>
          <span>Financed principal</span>
          <b>{inr(loan.principal)}</b>
        </div>
        <div>
          <span>Flat interest</span>
          <b>{inr(loan.total_interest)}</b>
        </div>
        <div>
          <span>EMIs total</span>
          <b>{inr(loan.total_due)}</b>
        </div>
        <div>
          <span>Term</span>
          <b>{loan.months} months</b>
        </div>
      </div>
      {loan.applicant && (
        <p className="note">
          PAN ending {loan.applicant.pan.slice(-4)} · Aadhaar ending{' '}
          {loan.applicant.aadhaar.slice(-4)} · Bank account ending{' '}
          {loan.applicant.bank_account.slice(-4)} · Monthly income{' '}
          {inr(loan.applicant.monthly_income)}
        </p>
      )}
      {loan.status === 'active' && admin && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
          <button className="btn sun" onClick={() => setAdvance(true)}>
            Record payment or advance
          </button>
          <button className="btn" onClick={() => setClosing(true)}>
            Close with settlement
          </button>
        </div>
      )}
      {loan.closure && (
        <p className="note" style={{ marginTop: 16 }}>
          <b>Loan closed on {date(loan.closure.closed_on)}</b>
          <br />
          {loan.closure.reason} · Interest waived {inr(loan.closure.waived_interest)} · Late fee
          waived {inr(loan.closure.waived_late_fee)}
        </p>
      )}
      {loan.closure_history
        ?.filter((item) => item.reversal_id)
        .map((item) => (
          <p className="note" key={item.id}>
            Earlier closure on {date(item.closed_on)} was reversed on {date(item.reversed_at)} by{' '}
            {item.reversed_by_name || 'Admin'}: {item.reversal_reason}
          </p>
        ))}
      <h3 style={{ marginTop: 22 }}>EMI schedule</h3>
      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Due date</th>
              <th>EMI</th>
              <th>Paid</th>
              <th>Remaining</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loan.installments.map((row) => (
              <tr key={row.id}>
                <td>{row.installment_no}</td>
                <td>{date(row.due_date)}</td>
                <td>{inr(row.amount_due)}</td>
                <td>{inr(row.amount_paid)}</td>
                <td>{inr(row.remaining_amount)}</td>
                <td>
                  <Pill
                    s={row.status}
                    label={
                      row.is_partial && row.status === 'overdue'
                        ? 'Part paid · Overdue'
                        : statusName(row.status)
                    }
                  />
                </td>
                <td>
                  {admin && loan.status === 'active' && Number(row.remaining_amount) > 0 ? (
                    <button className="btn sm sun" onClick={() => setPay(row)}>
                      Record payment
                    </button>
                  ) : row.payment_id ? (
                    <button
                      className="btn sm"
                      onClick={() =>
                        setReceipt(loan.ledger.find((item) => item.id === row.payment_id))
                      }
                    >
                      Receipt
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 style={{ marginTop: 22 }}>Payment ledger</h3>
      <p className="muted">
        Receipts and reversals are permanent records. Reverse the newest active receipt first; the
        customer balance is recalculated.
      </p>
      {loan.ledger.length ? (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Receipt</th>
                <th>Amount</th>
                <th>Late fee</th>
                <th>Mode</th>
                <th>Status</th>
                <th>Recorded by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {loan.ledger.map((item) => (
                <React.Fragment key={item.id}>
                  <tr>
                    <td>{date(item.paid_on)}</td>
                    <td className="mono">{item.id.slice(0, 8).toUpperCase()}</td>
                    <td>{inr(item.amount)}</td>
                    <td>{inr(item.late_fee_amount)}</td>
                    <td>{item.mode}</td>
                    <td>{item.reversal_id ? 'Reversed' : 'Effective'}</td>
                    <td>{item.recorded_by_name || 'System'}</td>
                    <td>
                      <button className="btn sm" onClick={() => setReceipt(item)}>
                        View receipt
                      </button>
                      {admin &&
                        !item.reversal_id &&
                        item.id === latestActiveReceipt?.id &&
                        (loan.status === 'active' ||
                          loan.closure?.final_receipt_id === item.id) && (
                          <button className="btn sm ghost" onClick={() => setReversing(item)}>
                            Reverse
                          </button>
                        )}
                    </td>
                  </tr>
                  {item.reversal_id && (
                    <tr>
                      <td>{date(item.reversed_at)}</td>
                      <td className="mono">Reversal</td>
                      <td>−{inr(item.amount)}</td>
                      <td>−{inr(item.late_fee_amount)}</td>
                      <td colSpan="2">{item.reversal_reason}</td>
                      <td>{item.reversed_by_name || 'Admin'}</td>
                      <td>Recorded</td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">No payments recorded yet.</p>
      )}
      <h3 style={{ marginTop: 22 }}>Documents &amp; receipts</h3>
      {loan.documents.length ? (
        <div className="list">
          {loan.documents.map((document) => (
            <a
              className="lrow"
              key={document.id}
              href={api.media(document.url)}
              target="_blank"
              rel="noreferrer"
            >
              <Icon name="download" />
              <div>
                <b>{document.title}</b>
                <small className="muted">
                  {document.category} · {date(document.created_at)}
                </small>
              </div>
            </a>
          ))}
        </div>
      ) : (
        <p className="muted">No documents uploaded yet.</p>
      )}
      {admin && (
        <div className="note" style={{ marginTop: 16 }}>
          <b>Upload documents</b>
          <div className="kgrid" style={{ marginTop: 8 }}>
            <select
              className="select"
              aria-label="Document category"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              <option value="identity">ID proof</option>
              <option value="agreement">Agreement</option>
              <option value="cheque">Cheque</option>
              <option value="bank">Bank document</option>
              <option value="receipt">Receipt</option>
              <option value="other">Other</option>
            </select>
            <select
              className="select"
              aria-label="Related receipt"
              value={paymentId}
              onChange={(event) => setPaymentId(event.target.value)}
            >
              <option value="">General loan document</option>
              {loan.ledger.map((item) => (
                <option key={item.id} value={item.id}>
                  Receipt {item.id.slice(0, 8).toUpperCase()} · {date(item.paid_on)}
                </option>
              ))}
            </select>
          </div>
          <input
            type="file"
            accept="image/*,.pdf"
            multiple
            disabled={uploading}
            onChange={upload}
            style={{ marginTop: 8, maxWidth: '100%' }}
          />
        </div>
      )}
      {pay && (
        <PaymentModal
          installment={pay}
          loan={loan}
          say={say}
          onClose={() => setPay(null)}
          onSaved={() => {
            setPay(null);
            reload();
          }}
        />
      )}
      {advance && (
        <PaymentModal
          loan={loan}
          say={say}
          onClose={() => setAdvance(false)}
          onSaved={() => {
            setAdvance(false);
            reload();
          }}
        />
      )}
      {closing && (
        <ClosureModal
          loan={loan}
          say={say}
          onClose={() => setClosing(false)}
          onSaved={() => {
            setClosing(false);
            reload();
          }}
        />
      )}
      {reversing && (
        <ReversalModal
          loan={loan}
          receipt={reversing}
          say={say}
          onClose={() => setReversing(null)}
          onSaved={() => {
            setReversing(null);
            reload();
          }}
        />
      )}
      {receipt && <ReceiptModal loan={loan} receipt={receipt} onClose={() => setReceipt(null)} />}
    </Modal>
  );
}

function PaymentModal({ installment, loan, say, onClose, onSaved }) {
  const defaultLateFee = installment?.due_date < today() ? Number(loan.late_fee_flat) : 0;
  const [form, setForm] = useState({
    request_id: crypto.randomUUID(),
    amount: installment ? Number(installment.remaining_amount) + defaultLateFee : '',
    paid_on: today(),
    mode: 'UPI',
    reference: '',
    note: '',
    late_fee: defaultLateFee,
  });
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      await api.post(
        installment
          ? `/api/finance/installments/${installment.id}/pay`
          : `/api/finance/loans/${loan.id}/payments`,
        form,
      );
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={
        installment ? `Record EMI #${installment.installment_no}` : 'Record payment or advance'
      }
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn sun" disabled={busy || Number(form.amount) <= 0} onClick={save}>
            Record payment
          </button>
        </>
      }
    >
      <p className="note">
        {installment
          ? `Remaining on this EMI: ${inr(installment.remaining_amount)}`
          : `Remaining on loan: ${inr(loan.outstanding)}. Money is applied to the oldest outstanding EMI first, then future EMIs. The flat-interest schedule stays unchanged.`}
      </p>
      <Field label="Total amount received (₹)" id="fi-amount">
        <input
          id="fi-amount"
          className="input"
          type="number"
          min="0.01"
          step="0.01"
          value={form.amount}
          onChange={set('amount')}
        />
      </Field>
      <Field label="Late fee included in amount (₹)" id="fi-late">
        <input
          id="fi-late"
          className="input"
          type="number"
          min="0"
          step="0.01"
          value={form.late_fee}
          onChange={set('late_fee')}
        />
      </Field>
      <Field label="Payment date" id="fi-paid-on">
        <input
          id="fi-paid-on"
          className="input"
          type="date"
          max={today()}
          value={form.paid_on}
          onChange={set('paid_on')}
        />
      </Field>
      <Field label="Payment mode" id="fi-mode">
        <select id="fi-mode" className="select" value={form.mode} onChange={set('mode')}>
          {['UPI', 'NEFT', 'RTGS', 'Cheque', 'Cash', 'Other'].map((mode) => (
            <option key={mode}>{mode}</option>
          ))}
        </select>
      </Field>
      <Field label="Reference / transaction ID" id="fi-ref">
        <input id="fi-ref" className="input" value={form.reference} onChange={set('reference')} />
      </Field>
      <Field label="Note" id="fi-note">
        <textarea
          id="fi-note"
          className="input"
          rows="2"
          value={form.note}
          onChange={set('note')}
        />
      </Field>
      <p className="muted">
        A permanent receipt records who entered the payment and how it was allocated.
      </p>
    </Modal>
  );
}

function ClosureModal({ loan, say, onClose, onSaved }) {
  const principal = loan.installments.reduce((sum, row) => sum + Number(row.principal_left), 0);
  const interest = loan.installments.reduce((sum, row) => sum + Number(row.interest_left), 0);
  const [form, setForm] = useState({
    request_id: crypto.randomUUID(),
    paid_on: today(),
    mode: 'UPI',
    reference: '',
    note: '',
    waive_interest: 0,
    late_fee_due: 0,
    waive_late_fee: 0,
    reason: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const finalAmount =
    Math.round(
      (principal +
        interest -
        Number(form.waive_interest || 0) +
        Number(form.late_fee_due || 0) -
        Number(form.waive_late_fee || 0)) *
        100,
    ) / 100;
  const valid =
    form.reason.trim() &&
    finalAmount >= 0 &&
    Number(form.waive_interest) <= interest &&
    Number(form.waive_late_fee) <= Number(form.late_fee_due);
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/api/finance/loans/${loan.id}/close`, { ...form, final_amount: finalAmount });
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Close loan with settlement"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn sun" disabled={busy || !valid} onClick={save}>
            Close loan
          </button>
        </>
      }
    >
      <p className="note">
        This action is permanent. Principal still due: <b>{inr(principal)}</b>. Interest still due:{' '}
        <b>{inr(interest)}</b>. The original schedule and all receipts remain visible.
      </p>
      <Field label="Interest waiver (₹)" id="fi-waive-interest">
        <input
          id="fi-waive-interest"
          className="input"
          type="number"
          min="0"
          max={interest}
          step="0.01"
          value={form.waive_interest}
          onChange={set('waive_interest')}
        />
      </Field>
      <Field label="Remaining late fee due (₹)" id="fi-fee-due">
        <input
          id="fi-fee-due"
          className="input"
          type="number"
          min="0"
          step="0.01"
          value={form.late_fee_due}
          onChange={set('late_fee_due')}
        />
      </Field>
      <Field label="Late fee waiver (₹)" id="fi-waive-fee">
        <input
          id="fi-waive-fee"
          className="input"
          type="number"
          min="0"
          max={form.late_fee_due}
          step="0.01"
          value={form.waive_late_fee}
          onChange={set('waive_late_fee')}
        />
      </Field>
      <p className="note">
        Final amount to collect: <b>{inr(finalAmount)}</b>
      </p>
      <Field label="Settlement date" id="fi-close-date">
        <input
          id="fi-close-date"
          className="input"
          type="date"
          max={today()}
          value={form.paid_on}
          onChange={set('paid_on')}
        />
      </Field>
      {finalAmount > 0 && (
        <>
          <Field label="Payment mode" id="fi-close-mode">
            <select id="fi-close-mode" className="select" value={form.mode} onChange={set('mode')}>
              {['UPI', 'NEFT', 'RTGS', 'Cheque', 'Cash', 'Other'].map((mode) => (
                <option key={mode}>{mode}</option>
              ))}
            </select>
          </Field>
          <Field label="Reference / transaction ID" id="fi-close-ref">
            <input
              id="fi-close-ref"
              className="input"
              value={form.reference}
              onChange={set('reference')}
            />
          </Field>
        </>
      )}
      <Field label="Reason for settlement and waivers" id="fi-close-reason">
        <textarea
          id="fi-close-reason"
          className="input"
          rows="3"
          value={form.reason}
          onChange={set('reason')}
        />
      </Field>
    </Modal>
  );
}

function ReceiptModal({ loan, receipt, onClose }) {
  if (!receipt) return null;
  return (
    <Modal
      title={`Finance receipt ${receipt.id.slice(0, 8).toUpperCase()}`}
      onClose={onClose}
      footer={
        <button className="btn sun" onClick={onClose}>
          Done
        </button>
      }
    >
      <p>
        <b>{loan.applicant_name}</b> · {loan.unit_no} · {loan.project_name}
      </p>
      <p>
        Lead Number: <b className="mono">{loan.lead_number}</b>
      </p>
      {receipt.reversal_id && (
        <p className="note">
          <b>REVERSED</b> on {date(receipt.reversed_at)} by {receipt.reversed_by_name || 'Admin'}:{' '}
          {receipt.reversal_reason}. This receipt no longer counts toward the loan balance.
        </p>
      )}
      <div className="specs">
        <div>
          <span>Paid on</span>
          <b>{date(receipt.paid_on)}</b>
        </div>
        <div>
          <span>Total received</span>
          <b>{inr(receipt.amount)}</b>
        </div>
        <div>
          <span>Late fee</span>
          <b>{inr(receipt.late_fee_amount)}</b>
        </div>
        <div>
          <span>Mode</span>
          <b>{receipt.mode}</b>
        </div>
        <div>
          <span>Reference</span>
          <b>{receipt.reference || '—'}</b>
        </div>
        <div>
          <span>Recorded by</span>
          <b>{receipt.recorded_by_name || 'System'}</b>
        </div>
      </div>
      <div>
        <b>Applied to EMIs</b>
        {receipt.allocations?.length ? (
          receipt.allocations.map((part) => (
            <p key={part.installment_id}>
              EMI #{part.installment_no}: principal {inr(part.principal_amount)} · interest{' '}
              {inr(part.interest_amount)}
            </p>
          ))
        ) : (
          <p className="muted">Late fee only</p>
        )}
      </div>
      {receipt.note && <p className="note">{receipt.note}</p>}
    </Modal>
  );
}

function ReversalModal({ loan, receipt, say, onClose, onSaved }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/api/finance/loans/${loan.id}/receipts/${receipt.id}/reverse`, {
        reason: reason.trim(),
      });
      say('Receipt reversed; EMI balance updated');
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Reverse finance receipt"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn danger-btn" disabled={busy || !reason.trim()} onClick={save}>
            Reverse receipt
          </button>
        </>
      }
    >
      <p className="note">
        Reverse receipt {receipt.id.slice(0, 8).toUpperCase()} for {inr(receipt.amount)}. The
        original receipt stays in the ledger. Its EMI allocations and late fee stop counting, and
        the buyer will be notified.
      </p>
      {loan.closure?.final_receipt_id === receipt.id && (
        <p className="note">
          This will reopen the loan and undo the closure waivers. A new payment or settlement can
          close it again.
        </p>
      )}
      <Field label="Reason for reversal" id="fi-reversal-reason">
        <textarea
          id="fi-reversal-reason"
          className="input"
          rows="3"
          maxLength="1000"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
    </Modal>
  );
}

function CustomerFinance() {
  const [loans] = useLoad(() => api.get('/api/finance/mine'), []);
  const [receipt, setReceipt] = useState(null);
  if (!loans)
    return (
      <div className="page">
        <Loading />
      </div>
    );
  return (
    <div className="page wide">
      <div className="pagehead">
        <div>
          <h2>My EMIs</h2>
          <p>Your builder-financed home, payment schedule and receipts.</p>
        </div>
      </div>
      {loans.length === 0 ? (
        <Empty icon="receipt" title="No EMI plan linked to your login" />
      ) : (
        loans.map((loan) => (
          <div key={loan.id} className="card" style={{ marginBottom: 20 }}>
            <div className="card-h">
              <div>
                <h3>
                  {loan.unit_no} · {loan.project_name}
                </h3>
                <span className="muted">
                  Lead Number {loan.lead_number} · {loan.plan_name}
                </span>
              </div>
              <Pill s={loan.status} />
            </div>
            <div className="card-b">
              <div className="specs three">
                <div>
                  <span>Financed principal</span>
                  <b>{inr(loan.principal)}</b>
                </div>
                <div>
                  <span>Total interest</span>
                  <b>{inr(loan.total_interest)}</b>
                </div>
                <div>
                  <span>Remaining</span>
                  <b>{inr(loan.outstanding)}</b>
                </div>
              </div>
              {loan.closure && (
                <p className="note" style={{ marginTop: 12 }}>
                  Closed on {date(loan.closure.closed_on)} · Interest waived{' '}
                  {inr(loan.closure.waived_interest)} · Late fee waived{' '}
                  {inr(loan.closure.waived_late_fee)}
                </p>
              )}
            </div>
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Due date</th>
                    <th>EMI</th>
                    <th>Paid</th>
                    <th>Remaining</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {loan.installments.map((row) => (
                    <tr key={row.id}>
                      <td>{row.installment_no}</td>
                      <td>{date(row.due_date)}</td>
                      <td>{inr(row.amount_due)}</td>
                      <td>{inr(row.amount_paid)}</td>
                      <td>{inr(row.remaining_amount)}</td>
                      <td>
                        <Pill
                          s={row.status}
                          label={
                            row.is_partial && row.status === 'overdue'
                              ? 'Part paid · Overdue'
                              : statusName(row.status)
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card-b">
              <h3>Receipts</h3>
              {loan.ledger.length ? (
                <div className="list">
                  {loan.ledger.map((item) => (
                    <button
                      className="lrow btnrow"
                      key={item.id}
                      onClick={() => setReceipt({ loan, item })}
                    >
                      <Icon name="receipt" />
                      <div style={{ flex: 1 }}>
                        <b>
                          {inr(item.amount)} · {date(item.paid_on)}
                          {item.reversal_id ? ' · Reversed' : ''}
                        </b>
                        <small className="muted">
                          Receipt {item.id.slice(0, 8).toUpperCase()} · {item.mode}
                        </small>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="muted">No receipts yet.</p>
              )}
              <h3 style={{ marginTop: 18 }}>Documents</h3>
              {loan.documents.length ? (
                <div className="list">
                  {loan.documents.map((document) => (
                    <a
                      className="lrow"
                      key={document.id}
                      href={api.media(document.url)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Icon name="download" />
                      <div>
                        <b>{document.title}</b>
                        <small className="muted">{document.category}</small>
                      </div>
                    </a>
                  ))}
                </div>
              ) : (
                <p className="muted">No documents uploaded yet.</p>
              )}
            </div>
          </div>
        ))
      )}
      {receipt && (
        <ReceiptModal loan={receipt.loan} receipt={receipt.item} onClose={() => setReceipt(null)} />
      )}
    </div>
  );
}
