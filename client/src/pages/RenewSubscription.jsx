import React, { useState, useEffect } from 'react';
import { api } from '../api/index.js';
import { Icon, Modal } from '../components/ui.jsx';

export default function RenewSubscriptionModal({ isOpen, onClose, billing, onRenewed, say }) {
  const [plans, setPlans] = useState([]);
  const [selectedPlan, setSelectedPlan] = useState('');
  const [planError, setPlanError] = useState('');
  const [utrNumber, setUtrNumber] = useState('');
  const [paymentMode, setPaymentMode] = useState('upi');
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    setPlans([]);
    setPlanError('');
    api
      .get('/api/billing/plans')
      .then(({ plans: available }) => {
        if (!current) return;
        setPlans(available);
        setSelectedPlan((previous) =>
          available.some((plan) => plan.id === previous)
            ? previous
            : (available.find((plan) => plan.popular) || available[0])?.id || '',
        );
        if (!available.length) setPlanError('No paid plans are available.');
      })
      .catch((error) => {
        if (current) setPlanError(error.message);
      });
    return () => {
      current = false;
    };
  }, [isOpen]);
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  if (!isOpen) return null;

  const currentPlan = plans.find((p) => p.id === selectedPlan);
  const pending = billing?.pending_payment;
  const methods = billing?.payment_methods;

  const handleFileChange = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    if (f.type.startsWith('image/')) {
      const url = URL.createObjectURL(f);
      setPreviewUrl(url);
    } else {
      setPreviewUrl('');
    }
  };

  const copyToClipboard = (text, key) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    say?.('Copied to clipboard');
    setTimeout(() => setCopiedKey(''), 2500);
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (pending || billing?.is_lifetime || !currentPlan) return;
    if (!methods) {
      say?.('Subscription payment destinations have not been configured and verified yet.');
      return;
    }
    if (!utrNumber || utrNumber.trim().length < 6) {
      say?.('Please enter a valid 12-digit UTR / Transaction Reference number');
      return;
    }
    if (!file) {
      say?.('Please attach a screenshot or receipt of the payment');
      return;
    }

    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('plan_type', currentPlan.id);
      fd.append('amount', currentPlan.price);
      fd.append('duration_days', currentPlan.durationDays);
      fd.append('utr_number', utrNumber.trim());
      fd.append('payment_mode', paymentMode);
      fd.append('screenshot', file);

      const res = await api.post('/api/billing/submit-proof', fd);
      say?.(res.message || 'Payment proof submitted successfully!');
      onRenewed?.();
      onClose();
    } catch (err) {
      say?.(err.message || 'Failed to submit payment proof');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ zIndex: 9999 }}>
      <div
        className="modal-box renew-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: 820,
          width: '94%',
          maxHeight: '92vh',
          overflowY: 'auto',
          background: 'light-dark(#0f172a, #161616)',
          color: 'light-dark(#f8fafc, #f5f5f5)',
          border: '1px solid #334155',
          borderRadius: 16,
          padding: '24px 28px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            marginBottom: 16,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <span
                style={{
                  background: 'light-dark(#38bdf8, #161616)',
                  color: 'light-dark(#0f172a, #e4e4e4)',
                  fontSize: 11,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 4,
                  textTransform: 'uppercase',
                }}
              >
                Subscription Plans
              </span>
              {billing?.is_expired && (
                <span
                  style={{
                    background: 'light-dark(#ef4444, #161616)',
                    color: 'light-dark(#fff, #f5f5f5)',
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 4,
                  }}
                >
                  Plan Expired
                </span>
              )}
            </div>
            <h2
              style={{
                margin: 0,
                fontSize: 22,
                fontWeight: 800,
                color: 'light-dark(#fff, #f5f5f5)',
              }}
            >
              Choose Your Nivaas Builder Plan
            </h2>
            <p style={{ margin: '4px 0 0', color: 'light-dark(#94a3b8, #ababab)', fontSize: 13 }}>
              Full AI Real Estate Suite · Dedicated Database · WhatsApp Automation · Zero Hidden
              Charges
            </p>
          </div>
          <button
            className="iconbtn"
            onClick={onClose}
            aria-label="Close modal"
            style={{ color: 'light-dark(#94a3b8, #ababab)' }}
          >
            <Icon name="x" />
          </button>
        </div>

        {pending && (
          <div
            style={{
              background: 'rgba(234, 179, 8, 0.12)',
              border: '1px solid #eab308',
              borderRadius: 10,
              padding: '14px 18px',
              marginBottom: 20,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                color: 'light-dark(#facc15, #facc15)',
                fontWeight: 700,
                fontSize: 14,
              }}
            >
              <Icon name="clock" /> Payment Verification In Progress
            </div>
            <p
              style={{
                margin: '4px 0 0',
                color: 'light-dark(#fef08a, #fef08a)',
                fontSize: 12.5,
                lineHeight: 1.5,
              }}
            >
              Your receipt is under review.{' '}
              {billing?.is_expired
                ? 'Editing will resume once payment is approved.'
                : 'You can keep using your workspace until the current subscription expires.'}
            </p>
            {pending.receipt_url && (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  try {
                    const file = await api.getBlob(pending.receipt_url);
                    const url = URL.createObjectURL(file);
                    const link = document.createElement('a');
                    link.href = url;
                    link.download =
                      'payment-receipt.' +
                      (file.type === 'application/pdf' ? 'pdf' : file.type.split('/')[1] || 'png');
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  } catch (error) {
                    say?.(error.message);
                  }
                }}
              >
                Download receipt
              </button>
            )}
          </div>
        )}

        {planError && <p role="alert">{planError}</p>}
        {billing?.is_lifetime && <p>This workspace has lifetime access.</p>}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 12,
            marginBottom: 24,
          }}
        >
          {plans.map((p) => {
            const isSelected = selectedPlan === p.id;
            return (
              <div
                key={p.id}
                onClick={() => setSelectedPlan(p.id)}
                style={{
                  background: isSelected ? 'rgba(56, 189, 248, 0.08)' : '#1e293b',
                  border: isSelected ? '2px solid #38bdf8' : '1px solid #334155',
                  borderRadius: 12,
                  padding: '16px 14px',
                  cursor: 'pointer',
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  transition: 'all 0.15s ease',
                }}
              >
                {p.popular && (
                  <span
                    style={{
                      position: 'absolute',
                      top: -10,
                      right: 12,
                      background: 'light-dark(#2563eb, #161616)',
                      color: 'light-dark(#fff, #f5f5f5)',
                      fontSize: 10,
                      fontWeight: 800,
                      padding: '2px 8px',
                      borderRadius: 9999,
                    }}
                  >
                    MOST POPULAR
                  </span>
                )}
                {p.lifetime && (
                  <span
                    style={{
                      position: 'absolute',
                      top: -10,
                      right: 12,
                      background: 'light-dark(#10b981, #161616)',
                      color: 'light-dark(#fff, #f5f5f5)',
                      fontSize: 10,
                      fontWeight: 800,
                      padding: '2px 8px',
                      borderRadius: 9999,
                    }}
                  >
                    VIP DEAL
                  </span>
                )}
                <div
                  style={{
                    fontWeight: 700,
                    fontSize: 14,
                    color: isSelected ? '#38bdf8' : '#e2e8f0',
                    marginBottom: 6,
                  }}
                >
                  {p.name}
                </div>
                <div
                  style={{
                    fontSize: 22,
                    fontWeight: 800,
                    color: 'light-dark(#fff, #f5f5f5)',
                    marginBottom: 4,
                  }}
                >
                  ₹{p.price.toLocaleString('en-IN')}
                </div>
                {p.discountNote && (
                  <div
                    style={{
                      fontSize: 11,
                      color: 'light-dark(#10b981, #83dbbd)',
                      fontWeight: 600,
                      marginBottom: 8,
                    }}
                  >
                    {p.discountNote}
                  </div>
                )}
                <ul
                  style={{
                    margin: '8px 0 0',
                    paddingLeft: 14,
                    fontSize: 11.5,
                    color: 'light-dark(#94a3b8, #ababab)',
                    lineHeight: 1.4,
                    flex: 1,
                  }}
                >
                  {p.features?.slice(0, 3).map((feat, idx) => (
                    <li key={idx} style={{ marginBottom: 3 }}>
                      {feat}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>

        {/* Payment & Screenshot Submission Section */}
        <div
          style={{
            background: 'light-dark(#1e293b, #161616)',
            border: '1px solid #334155',
            borderRadius: 12,
            padding: 20,
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: 24,
              alignItems: 'start',
            }}
          >
            {/* Left Column: Bank & UPI Info */}
            {methods && currentPlan && !pending && !billing?.is_lifetime ? (
              <div>
                <h3
                  style={{
                    margin: '0 0 12px',
                    fontSize: 15,
                    fontWeight: 700,
                    color: 'light-dark(#38bdf8, #ababab)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Icon name="receipt" /> Step 1: Pay ₹
                  {(currentPlan?.price || 0).toLocaleString('en-IN')} via UPI or NEFT
                </h3>

                <div
                  style={{
                    background: 'light-dark(#0f172a, #161616)',
                    border: '1px solid #334155',
                    borderRadius: 8,
                    padding: 14,
                    marginBottom: 14,
                  }}
                >
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: 'light-dark(#94a3b8, #ababab)',
                      textTransform: 'uppercase',
                      marginBottom: 6,
                    }}
                  >
                    Official UPI ID (Instant)
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <code
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        color: 'light-dark(#38bdf8, #ababab)',
                      }}
                    >
                      {methods.upi.upiId}
                    </code>
                    <button
                      type="button"
                      className="btn sm ghost"
                      style={{ fontSize: 11, padding: '3px 8px' }}
                      onClick={() => copyToClipboard(methods.upi.upiId, 'upi')}
                    >
                      {copiedKey === 'upi' ? '✓ Copied' : 'Copy UPI'}
                    </button>
                  </div>
                  <div
                    style={{ fontSize: 11, color: 'light-dark(#64748b, #ababab)', marginTop: 4 }}
                  >
                    Scan on PhonePe / Google Pay / Paytm / BHIM
                  </div>
                </div>

                <div
                  style={{
                    background: 'light-dark(#0f172a, #161616)',
                    border: '1px solid #334155',
                    borderRadius: 8,
                    padding: 14,
                  }}
                >
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: 'light-dark(#94a3b8, #ababab)',
                      textTransform: 'uppercase',
                      marginBottom: 6,
                    }}
                  >
                    Bank Current Account (NEFT / RTGS / IMPS)
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      lineHeight: 1.6,
                      color: 'light-dark(#cbd5e1, #ababab)',
                    }}
                  >
                    <div>
                      <b>Beneficiary:</b> {methods.bank.accountName}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span>
                        <b>A/C No:</b>{' '}
                        <code style={{ color: 'light-dark(#fff, #f5f5f5)' }}>
                          {methods.bank.accountNumber}
                        </code>
                      </span>
                      <button
                        type="button"
                        className="btn sm ghost"
                        style={{ fontSize: 11, padding: '2px 6px' }}
                        onClick={() => copyToClipboard(methods.bank.accountNumber, 'ac')}
                      >
                        {copiedKey === 'ac' ? '✓ Copied' : 'Copy'}
                      </button>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span>
                        <b>IFSC:</b>{' '}
                        <code style={{ color: 'light-dark(#fff, #f5f5f5)' }}>
                          {methods.bank.ifscCode}
                        </code>
                      </span>
                      <button
                        type="button"
                        className="btn sm ghost"
                        style={{ fontSize: 11, padding: '2px 6px' }}
                        onClick={() => copyToClipboard(methods.bank.ifscCode, 'ifsc')}
                      >
                        {copiedKey === 'ifsc' ? '✓ Copied' : 'Copy'}
                      </button>
                    </div>
                    <div>
                      <b>Bank:</b> {methods.bank.bankName}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div
                role="status"
                style={{
                  border: '1px solid #f59e0b',
                  borderRadius: 8,
                  padding: 16,
                  color: 'light-dark(#fcd34d, #fcd34d)',
                  lineHeight: 1.5,
                }}
              >
                {pending
                  ? 'Wait for the current review before sending another receipt.'
                  : billing?.is_lifetime
                    ? 'No renewal payment is due.'
                    : !methods
                      ? 'Contact support before paying. The payment destinations have not been verified.'
                      : 'Select an available plan to see payment instructions.'}
              </div>
            )}

            {/* Right Column: Upload Proof Form */}
            <form onSubmit={handleSubmit}>
              <h3
                style={{
                  margin: '0 0 12px',
                  fontSize: 15,
                  fontWeight: 700,
                  color: 'light-dark(#10b981, #83dbbd)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Icon name="checkCircle" /> Step 2: Submit UTR &amp; Payment Screenshot
              </h3>

              <div style={{ marginBottom: 12 }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'light-dark(#cbd5e1, #ababab)',
                    marginBottom: 4,
                  }}
                >
                  Payment Mode
                </label>
                <select
                  className="select"
                  style={{
                    width: '100%',
                    background: 'light-dark(#0f172a, #161616)',
                    borderColor: 'light-dark(#334155, #303030)',
                    color: 'light-dark(#fff, #f5f5f5)',
                  }}
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value)}
                >
                  <option value="upi">UPI (GPay / PhonePe / Paytm)</option>
                  <option value="neft">NEFT / RTGS Bank Transfer</option>
                  <option value="imps">IMPS Instant Transfer</option>
                </select>
              </div>

              <div style={{ marginBottom: 14 }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'light-dark(#cbd5e1, #ababab)',
                    marginBottom: 4,
                  }}
                >
                  UTR / Reference / Transaction ID *
                </label>
                <input
                  type="text"
                  className="input"
                  style={{
                    width: '100%',
                    background: 'light-dark(#0f172a, #161616)',
                    borderColor: 'light-dark(#334155, #303030)',
                    color: 'light-dark(#fff, #f5f5f5)',
                    fontSize: 13,
                  }}
                  placeholder="e.g. 432198765432 or UPI Ref No"
                  value={utrNumber}
                  onChange={(e) => setUtrNumber(e.target.value)}
                  required
                />
              </div>

              <div style={{ marginBottom: 16 }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'light-dark(#cbd5e1, #ababab)',
                    marginBottom: 4,
                  }}
                >
                  Attach Payment Screenshot / Receipt *
                </label>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={handleFileChange}
                  style={{ fontSize: 12, color: 'light-dark(#94a3b8, #ababab)' }}
                  required
                />
                {previewUrl && (
                  <div style={{ marginTop: 8 }}>
                    <img
                      src={previewUrl}
                      alt="Payment Screenshot Preview"
                      style={{ maxHeight: 110, borderRadius: 6, border: '1px solid #334155' }}
                    />
                  </div>
                )}
              </div>

              <button
                type="submit"
                className="btn sun"
                disabled={
                  submitting || !methods || !currentPlan || !!pending || !!billing?.is_lifetime
                }
                style={{ width: '100%', padding: '12px 16px', fontSize: 14, fontWeight: 700 }}
              >
                {submitting
                  ? 'Submitting Proof…'
                  : `Submit Proof for ₹${(currentPlan?.price || 0).toLocaleString('en-IN')}`}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
