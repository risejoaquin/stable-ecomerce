import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransferReview, attachTransferReceipt, decideTransferReview, transferReviewSummary } from '../transfer-review.mjs';

const start = () => createTransferReview({ folio: 'GW-TEST123', expectedAmountCents: 13500, now: 100 });
const attach = (state, version = 'media-v1', contentDigest = 'a'.repeat(64), now = 200) =>
  attachTransferReceipt(state, { receiptKey: 'private-img-01', receiptVersion: version, contentDigest, now });
const options = { operatorId: 'operator-test', now: 300 };
const approval = { requestId: 'approve-GW-01', receiptVersion: 'media-v1', decision: 'approve',
  creditedReference: 'BANK-TEST028', creditedAmountCents: 13500 };

test('receipt alone cannot approve or expose the storage key', () => {
  const noReceipt = start();
  assert.deepEqual(transferReviewSummary(noReceipt), { status: 'needsReceipt', hasReceipt: false });
  assert.throws(() => decideTransferReview(noReceipt, approval, options), /STALE_TRANSFER_RECEIPT/);
  const upload = attach(noReceipt);
  assert.deepEqual(transferReviewSummary(upload.state), { status: 'pendingReview', hasReceipt: true, receiptVersion: 'media-v1' });
  assert.equal(upload.authorizeFulfillment, undefined);
  assert.equal(attach(upload.state).duplicate, true);
});

test('only authenticated review of exact credited amount and private reference authorizes fulfillment', () => {
  const pending = attach(start()).state;
  for (const [patch,error] of [
    [{ creditedAmountCents: 13501 }, /TRANSFER_AMOUNT_MISMATCH/],
    [{ creditedAmountCents: '13500' }, /TRANSFER_AMOUNT_MISMATCH/],
    [{ creditedReference: '  ' }, /INVALID_CREDITED_REFERENCE/],
    [{ receiptVersion: 'stale' }, /STALE_TRANSFER_RECEIPT/],
  ]) assert.throws(() => decideTransferReview(pending, { ...approval, ...patch }, options), error);
  assert.throws(() => decideTransferReview(pending, approval, { ...options, operatorId: '' }), /INVALID_TRANSFER_DECISION/);
  const result = decideTransferReview(pending, approval, options);
  assert.equal(result.authorizeFulfillment, true);
  assert.equal(result.state.status, 'approved');
  assert.match(result.state.creditFingerprint, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(result.state).includes(approval.creditedReference));
  assert.equal(decideTransferReview(result.state, approval, { ...options, now: 400 }).authorizeFulfillment, false);
  assert.throws(() => decideTransferReview(result.state, { ...approval, note: 'changed' }, options), /TRANSFER_REQUEST_ID_CONFLICT/);
  assert.throws(() => decideTransferReview(result.state, { ...approval, requestId: 'again' }, options), /TRANSFER_NOT_REVIEWABLE/);
  assert.throws(() => attach(result.state, 'media-v2', 'b'.repeat(64), 400), /TRANSFER_ALREADY_APPROVED/);
});

test('no reflejado retains the pending status and protects against approving a stale image', () => {
  const pending = attach(start()).state;
  const reject = { requestId: 'reject-GW-01', receiptVersion: 'media-v1', decision: 'reject' };
  assert.throws(() => decideTransferReview(pending, reject, options), /INVALID_TRANSFER_NOTE/);
  const result = decideTransferReview(pending, { ...reject, note: 'No se encontró el abono.' }, { ...options, now: 200 });
  assert.equal(result.state.status, 'pendingReview');
  assert.equal(result.authorizeFulfillment, false);
  assert.equal(attach(result.state).duplicate, true);
  const next = attach(result.state, 'media-v2', 'b'.repeat(64), 250).state;
  assert.equal(next.status, 'pendingReview');
  assert.throws(() => decideTransferReview(next, approval, options), /STALE_TRANSFER_RECEIPT/);
  assert.equal(decideTransferReview(next, { ...approval, receiptVersion: 'media-v2' }, options).authorizeFulfillment, true);
});

test('normalized duplicate bank references have one private fingerprint across orders', () => {
  const a = decideTransferReview(attach(start()).state, approval, options).state;
  const b = decideTransferReview(attach({ ...start(), folio: 'GW-TEST124' }).state,
    { ...approval, creditedReference: ' bank test028 ' }, options).state;
  assert.equal(a.creditFingerprint, b.creditFingerprint);
});

test('a credited movement can be verified without any image', () => {
 const pending = start();
 const wait = decideTransferReview(pending, {requestId:'wait',decision:'not_reflected'}, options);
 assert.equal(wait.state.status, 'needsReceipt');
 assert.equal(wait.authorizeFulfillment, false);
 assert.equal(transferReviewSummary(wait.state).latestDecision,'not_reflected');
 const {receiptVersion,...without}=approval;
 assert.equal(decideTransferReview(wait.state, without, {...options,now:400}).authorizeFulfillment,true);
});
