import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectCardBrand,
  fmtMoney,
  fmtUsdCents,
  formatCardNumberInput,
  formatSavedMethodLabel,
  formatTransactionMethodLabel,
  isValidUpiVpa,
  parseExpiry,
  passesLuhn,
  tokenizeDemoCardInBrowser,
} from '../src/services/plans.ts';

describe('billing helpers', () => {
  it('detects card brands and formats 4-digit groups cleanly', () => {
    assert.equal(detectCardBrand('4242424242424242'), 'Visa');
    assert.equal(detectCardBrand('5555000005003155'), 'Mastercard');
    assert.equal(detectCardBrand('378282246310005'), 'Amex');
    assert.equal(formatCardNumberInput('4242424242424242'), '4242 4242 4242 4242');
  });

  it('validates test card numbers with Luhn and parses MM/YY expiries', () => {
    assert.equal(passesLuhn('4242 4242 4242 4242'), true);
    assert.equal(passesLuhn('5555 0000 0500 3155'), true);
    assert.equal(passesLuhn('4000 0000 0000 0002'), true);
    assert.equal(passesLuhn('4242 4242 4242 4241'), false);

    assert.deepEqual(parseExpiry('12/29'), { month: 12, year: 2029 });
    assert.deepEqual(parseExpiry('08/2030'), { month: 8, year: 2030 });
    assert.equal(parseExpiry('13/29'), null);
    assert.equal(fmtUsdCents(2900), '$29');
    assert.equal(fmtUsdCents(94800), '$948');
    assert.equal(fmtMoney(100, 'INR'), '₹1');
    assert.equal(fmtMoney(2900, 'USD'), '$29');
    assert.equal(fmtMoney(100, 'GBP'), '£1');
    assert.equal(fmtMoney(2500, 'GBP'), '£25');
    assert.equal(fmtMoney(2550, 'GBP'), '£25.50');
  });

  it('tokenizes demo cards in the browser and omits raw PAN and CVV from output', () => {
    const res = tokenizeDemoCardInBrowser({
      cardNumber: '5555 0000 0500 3155',
      expiry: '08/29',
      cvc: '315',
      cardholderName: 'Avery Sharma',
      presetId: null,
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.payload.card_brand, 'Mastercard');
      assert.equal(res.payload.card_last4, '3155');
      assert.equal(res.payload.card_token, 'tok_demo_3ds_3155');
      assert.equal(res.payload.exp_month, 8);
      assert.equal(res.payload.exp_year, 2029);
      const serialized = JSON.stringify(res.payload);
      assert.equal(serialized.includes('5555'), false);
      assert.equal(serialized.includes('"cvc"'), false);
      assert.equal(serialized.includes('"315"'), false);
    }

    const bad = tokenizeDemoCardInBrowser({
      cardNumber: '4242 4242 4242 4241',
      expiry: '12/29',
      cvc: '424',
      cardholderName: 'Bad Card',
    });
    assert.equal(bad.ok, false);
  });

  it('validates UPI VPAs and formats multi-method transaction & saved method labels', () => {
    assert.equal(isValidUpiVpa('success@razorpay'), true);
    assert.equal(isValidUpiVpa('avery.sharma@okaxis'), true);
    assert.equal(isValidUpiVpa('invalid-vpa'), false);

    assert.equal(
      formatTransactionMethodLabel({
        id: 'tx_1',
        plan_id: 'pro',
        billing_cycle: 'monthly',
        amount_cents: 249900,
        currency: 'INR',
        mode: 'live',
        provider: 'razorpay',
        payment_method_type: 'upi',
        status: 'succeeded',
        method_details: { method: 'upi', vpa_masked: 'pa***a@okaxis' },
        invoice_number: 'INV-RZP-1',
        created_at: 1,
      }),
      'UPI · pa***a@okaxis',
    );

    assert.equal(
      formatSavedMethodLabel({
        id: 'pm_1',
        provider: 'razorpay',
        mode: 'live',
        method_type: 'netbanking',
        display_label: 'Netbanking · HDFC',
        brand: 'Netbanking (HDFC)',
        last4: '0000',
        exp_month: 12,
        exp_year: 2029,
        cardholder_name: '',
        is_default: 1,
        created_at: 1,
      }),
      'Netbanking · HDFC',
    );
  });
});
