import prisma from '../db/prisma.js';
import { moneyMinor } from './numbers.js';
import { paymentFields } from './studentProfile.js';
import { cairoToday } from './academyDate.js';

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
// What a test's form sends about money; undefined when it sends nothing.
export function readTestPrice(body) {
  if (body.price === undefined) return undefined;
  if (body.price === null || body.price === '') fail('Enter the price of the test (0 if it is free).');
  return { amountMinor: moneyMinor(body.price, 'Test price'), ...paymentFields(body) };
}
export const testPaymentView = payment =>
  payment
    ? {
        price: Number(payment.amountMinor) / 100,
        paymentMethod: payment.paymentMethod,
        receiptNumber: payment.receiptNumber,
        paymentRecordedBy: payment.recordedBy,
        paidAt: payment.paidAt
      }
    : { price: 0, paymentMethod: null, receiptNumber: null, paymentRecordedBy: null, paidAt: null };

// Removes a test's payment and its check.
export async function removeTestPayment(payment) {
  if (!payment) return;
  await prisma.moneyCheck.deleteMany({ where: { kind: 'TEST', recordId: payment.id } });
  await prisma.testPayment.delete({ where: { id: payment.id } });
}

// Saves a test's price. Admins and the main mod change it at any time; like tuition, a branch mod cannot change money
// once it is recorded. Whoever first recorded the money stays its recorder, so it still goes through Checks.
export async function saveTestPrice(test, payment, price, user, manager) {
  if (!price) return payment;
  const same = payment
    ? payment.amountMinor === price.amountMinor &&
      payment.paymentMethod === price.paymentMethod &&
      payment.receiptNumber === price.receiptNumber
    : price.amountMinor === 0n;
  if (same) return payment;
  if (payment && !manager) fail('This money is already recorded. Ask the main mod or an admin to change it.', 403);
  if (price.amountMinor === 0n) {
    await removeTestPayment(payment);
    return null;
  }
  if (payment)
    return prisma.testPayment.update({ where: { id: payment.id }, data: { ...price, updatedBy: user.username } });
  return prisma.testPayment.create({
    data: {
      placementTestId: test.id,
      studentId: test.studentId,
      studentName: test.student.name,
      branch: test.branch,
      ...price,
      recordedBy: user.username
    }
  });
}

// Money paid while waiting for a course in the given Cairo months (held or kept), for income.
export async function waitingPaymentsIn(client, months, where) {
  return (await testPaymentsIn(client, months, where, 'pendingPayment')).filter(p => ['HELD', 'KEPT'].includes(p.status));
}

// Test payments of the given Cairo months ("YYYY-MM"), for income.
export async function testPaymentsIn(client, months, where, table = 'testPayment') {
  const from = new Date(months[0] + '-01T00:00:00Z'),
    to = new Date(months[months.length - 1] + '-01T00:00:00Z');
  from.setUTCDate(from.getUTCDate() - 1);
  to.setUTCMonth(to.getUTCMonth() + 1);
  to.setUTCDate(to.getUTCDate() + 1);
  const rows = await client[table].findMany({
    where: { paidAt: { gte: from, lt: to }, ...where },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }]
  });
  return rows
    .map(row => ({ ...row, month: cairoToday(row.paidAt).slice(0, 7) }))
    .filter(row => months.includes(row.month));
}
