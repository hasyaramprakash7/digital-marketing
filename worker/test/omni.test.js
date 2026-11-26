import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleMatches, parseLeadFields, phoneInText, fillParams } from '../src/lib/social.js';
import { cleanAdInput } from '../src/lib/marketing.js';

test('comment rules match whole keywords, any case, per post', () => {
  const r = { active: 1, media_id: null, keywords: '["PRICE","location"]' };
  assert.equal(ruleMatches(r, 'what is the price?', 'm1'), true);
  assert.equal(ruleMatches(r, 'Location pls', 'm1'), true);
  assert.equal(ruleMatches(r, 'priceless view', 'm1'), false);
  assert.equal(ruleMatches({ ...r, media_id: 'm2' }, 'price', 'm1'), false);
  assert.equal(ruleMatches({ ...r, keywords: '[]' }, 'anything', 'm1'), true);
  assert.equal(ruleMatches({ ...r, active: 0 }, 'price', 'm1'), false);
  assert.equal(ruleMatches({ ...r, keywords: '["ధర"]' }, 'ధర ఎంత?', 'm1'), true);
});

test('lead form fields: name, phone, email from Meta field_data', () => {
  const f = parseLeadFields([{ name: 'full_name', values: ['Ravi K'] }, { name: 'phone_number', values: ['+919876543210'] }, { name: 'email', values: ['r@x.in'] }, { name: 'budget', values: ['50L'] }]);
  assert.deepEqual([f.name, f.phone, f.email, f.answers.budget], ['Ravi K', '+919876543210', 'r@x.in', '50L']);
});

test('phone numbers typed in DMs become WhatsApp numbers', () => {
  assert.equal(phoneInText('my number is 98765 43210'), '919876543210');
  assert.equal(phoneInText('call +91-9876543210 pls'), '919876543210');
  assert.equal(phoneInText('price for 2bhk'), null);
});

test('template params fill {name}', () => {
  assert.deepEqual(fillParams(['{name}', '{business}', '{x}'], { name: 'Asha', business: 'RK' }), ['Asha', 'RK', '-']);
});

test('ad launcher input is validated', () => {
  const bad = cleanAdInput({ goal: 'nope', dailyBudget: 10 });
  assert.ok(bad.errors.length >= 3);
  const ok = cleanAdInput({ goal: 'whatsapp', dailyBudget: 500, city: 'Hyderabad', primary: 'Visit our site', mediaUrl: 'https://x/y.jpg', ageMin: 10, ageMax: 99 });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.targeting.ageMin, 18); assert.equal(ok.value.targeting.ageMax, 65);
  assert.equal(cleanAdInput({ goal: 'lead_form', dailyBudget: 500, city: 'X', primary: 'p', mediaUrl: 'https://a.jpg' }).errors[0], 'Pick the instant form for a Lead Form ad.');
});
