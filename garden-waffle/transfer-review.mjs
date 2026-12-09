import { createHash } from 'node:crypto';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,179}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const text = (value, max) => typeof value === 'string' && value.length <= max &&
  !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : '';
const identifier = value => typeof value === 'string' && idPattern.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const cents = n => Number.isSafeInteger(n) && n > 0;
const timestamp = n => Number.isSafeInteger(n) && n > 0;

export class TransferReviewError extends Error {
  constructor(code) { super(code); this.name = 'TransferReviewError'; this.code = code; }
}
const fail = code => { throw new TransferReviewError(code); };
const checkState = state => {
  if (!state || !['needsReceipt','pendingReview','approved','rejected'].includes(state.status) ||
      !identifier(state.folio) || !cents(state.expectedAmountCents)) fail('INVALID_TRANSFER_STATE');
};
const bankFingerprint = value => {
  const normalized = text(value, 100).replace(/[ -]/g, '').toUpperCase();
  if (!/^[A-Z0-9]{5,64}$/.test(normalized)) fail('INVALID_CREDITED_REFERENCE');
  return digest('garden-waffle-credit-v1:' + normalized);
};

export function createTransferReview({ folio, expectedAmountCents, now }) {
  if (!identifier(folio) || !cents(expectedAmountCents) || !timestamp(now)) fail('INVALID_TRANSFER_ORDER');
  return { status: 'needsReceipt', folio, expectedAmountCents, updatedAt: now };
}

// Input must come from the authenticated intake after private storage and media validation.
export function attachTransferReceipt(state, { receiptKey, receiptVersion, contentDigest, now }) {
  checkState(state);
  if (!identifier(receiptKey) || !identifier(receiptVersion) ||
      typeof contentDigest !== 'string' || !digestPattern.test(contentDigest) ||
      !timestamp(now) || now < state.updatedAt) fail('INVALID_TRANSFER_RECEIPT');
  if (state.status === 'approved') fail('TRANSFER_ALREADY_APPROVED');
  if (state.receipt?.contentDigest === contentDigest) {
    if (state.status === 'rejected') fail('REJECTED_RECEIPT_REUSED');
    return { state, duplicate: true };
  }
  if (state.receipt?.version === receiptVersion) fail('TRANSFER_RECEIPT_VERSION_REUSED');
  return {
    state: { ...state, status: 'pendingReview', updatedAt: now,
      receipt: { key: receiptKey, version: receiptVersion, contentDigest } },
    duplicate: false,
  };
}

// Caller must persist new state, the unique credit fingerprint, and the approval effects atomically.
// Use a globally unique request ID with a persisted request hash. Retry lookup precedes mutation.
export function decideTransferReview(state, {
  requestId, receiptVersion, decision: incomingDecision, creditedReference, creditedAmountCents, note,
}, { operatorId, now }) {
  checkState(state);
  const decision = incomingDecision === 'not_reflected' ? 'reject' : incomingDecision;
  if (!identifier(requestId) || (receiptVersion != null && !identifier(receiptVersion)) || !identifier(operatorId) ||
      !timestamp(now) || now < state.updatedAt || !['approve','reject'].includes(decision)) fail('INVALID_TRANSFER_DECISION');
  const safeNote = text(note, 240) || (note == null && incomingDecision === 'not_reflected' ? 'El abono aún no se ha reflejado.' : '');
  if ((note != null && !safeNote) || (decision === 'reject' && !safeNote)) fail('INVALID_TRANSFER_NOTE');
  let creditFingerprint;
  if (decision === 'approve') {
    if (!cents(creditedAmountCents) || creditedAmountCents !== state.expectedAmountCents) fail('TRANSFER_AMOUNT_MISMATCH');
    creditFingerprint = bankFingerprint(creditedReference);
  } else if (creditedReference !== undefined || creditedAmountCents !== undefined) {
    fail('UNEXPECTED_CREDIT_DETAILS');
  }
  const decisionFingerprint = digest(JSON.stringify([
    state.folio, requestId, receiptVersion ?? null, decision, operatorId, creditFingerprint ?? null, safeNote,
  ]));
  if (state.lastDecision?.requestId === requestId) {
    if (state.lastDecision.fingerprint !== decisionFingerprint) fail('TRANSFER_REQUEST_ID_CONFLICT');
    return { state, duplicate: true, authorizeFulfillment: false };
  }
  if (state.status === 'approved') fail('TRANSFER_NOT_REVIEWABLE');
  if ((state.receipt?.version ?? null) !== (receiptVersion ?? null)) fail('STALE_TRANSFER_RECEIPT');
  return {
    state: {
      ...state, status: decision === 'approve' ? 'approved' : state.status, updatedAt: now,
      lastDecision: { requestId, fingerprint: decisionFingerprint, decision, operatorId, at: now, note: safeNote },
      ...(creditFingerprint ? { creditFingerprint } : {}),
    },
    duplicate: false,
    authorizeFulfillment: decision === 'approve',
  };
}

export function transferReviewSummary(state) {
  checkState(state);
  return { status: state.status, hasReceipt: Boolean(state.receipt),
    ...(state.receipt ? { receiptVersion: state.receipt.version } : {}),
    ...(state.lastDecision?.decision === 'reject' ? { latestDecision: 'not_reflected', notReflectedAt: state.lastDecision.at } : {}) };
}
