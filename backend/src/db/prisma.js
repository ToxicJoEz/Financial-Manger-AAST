import { auditContext, recordCause } from '../utils/auditContext.js';
import { auditData, snapshotChange } from '../utils/auditEvent.js';
import 'dotenv/config';
import { prepareRuntimeDatabase } from '../utils/runtimeDatabase.js';
import pkg from './prismaClient.js';
import { moneyStorage } from './moneyStorage.js';
export const Prisma = pkg.Prisma;
import { mutationContext, auditSnapshot } from '../utils/mutationContext.js';
prepareRuntimeDatabase();
const raw = new pkg.PrismaClient();
// Money is stored as whole piasters; the app reads and writes EGP through this layer (see moneyStorage.js).
const base = raw.$extends(moneyStorage);
// The plain client (stored values as they are, no activity snapshots): used by backup and restore.
export const rawPrisma = raw;
const mutations = new Set(['create', 'createMany', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert']);
const auditedModels = new Set([
  'user',
  'course',
  'cycle',
  'instructor',
  'student',
  'enrollment',
  'paymentEntry',
  'pendingAssignment',
  'payrollRecord',
  'payrollEarning',
  'instructorPaymentBatch',
  'bookPayment',
  'retainedEnrollmentIncome',
  'courseInstructor',
  'importBatch',
  'notification',
  'branchColor',
  'moneyCheck',
  'testPayment',
  'pendingStudent',
  'pendingPayment',
  'paymentRun'
]);

// Controllers use the same client inside atomic(), including their existing transaction callbacks.
const prisma = new Proxy(base, {
  get(target, property) {
    const context = mutationContext.getStore();
    const client = context?.tx || target;
    if (property === '$transaction' && context?.tx)
      return async callback => {
        if (typeof callback !== 'function') throw new Error('Nested batch transactions are unsupported.');
        return callback(prisma);
      };
    const member = client[property];
    if (auditedModels.has(property) && context?.tx)
      return new Proxy(member, {
        get(model, operation) {
          const method = model[operation];
          if (!mutations.has(operation)) return typeof method === 'function' ? method.bind(model) : method;
          return async args => {
            const before =
              operation === 'create' || operation === 'createMany' ? [] : await model.findMany({ where: args.where });
            const result = await method.call(model, args);
            const audit = auditContext.getStore();
            if (audit || context.actor) {
              const identity = property === 'branchColor' ? 'name' : 'id';
              const ids = before.map(row => row[identity]);
              const after =
                operation === 'delete' || operation === 'deleteMany'
                  ? []
                  : operation === 'createMany'
                    ? args.data
                    : await model.findMany({
                        where: ids.length ? { [identity]: { in: ids } } : { [identity]: result[identity] }
                      });
              if (audit) audit.changes.push(snapshotChange(property, operation, before, after));
              else
                await context.tx.systemLog.create({
                  data: {
                    action: `${property.toUpperCase()}_${operation.toUpperCase()}`,
                    description: JSON.stringify(snapshotChange(property, operation, before, after)),
                    actorUsername: context.actor
                  }
                });
            }
            return result;
          };
        }
      });
    return typeof member === 'function' ? member.bind(client) : member;
  }
});

export function atomic(handler, { timeout = 20000 } = {}) {
  return async (req, res, next) => {
    let response;
    const audit = auditContext.getStore();
    const buffered = Object.create(res);
    buffered.statusCode = res.statusCode || 200;
    buffered.status = code => {
      buffered.statusCode = code;
      return buffered;
    };
    buffered.json = body => {
      response = { status: buffered.statusCode, body };
      return buffered;
    };
    // Serializable transactions can be cancelled when two requests touch the same rows at once (Postgres asks to
    // retry). Nothing is saved from a cancelled run, so it is simply run again, up to 3 times.
    const serializationFailure = error => error?.code === 'P2034' || /could not serialize|write conflict|deadlock/i.test(String(error?.message || ''));
    try {
      for (let attempt = 1; ; attempt++) {
        response = undefined;
        buffered.statusCode = res.statusCode || 200;
        try {
      await base.$transaction(
        tx =>
          mutationContext.run({ tx, actor: req.user?.username }, async () => {
            await handler(req, buffered, error => {
              throw error;
            });
            if (!response) throw new Error('Mutation handler did not produce a response.');
            if (response.status >= 400)
              throw Object.assign(new Error('Request rejected'), { bufferedResponse: response });
            if (audit) {
              const data = await auditData(prisma, audit, req, response.status, response.body);
              await tx.systemLog.create({ data });
            }
          }),
        { maxWait: 10000, timeout, isolationLevel: 'Serializable' }
      );
          break;
        } catch (error) {
          if (attempt >= 3 || !serializationFailure(error)) throw error;
          await new Promise(resolve => setTimeout(resolve, 15 + Math.random() * 60));
        }
      }
      if (audit) audit.persisted = true;
      res.status(response.status).json(response.body);
    } catch (error) {
      if (error.bufferedResponse) return res.status(error.bufferedResponse.status).json(error.bufferedResponse.body);
      // Keep the real cause (e.g. a database conflict code) for the activity log.
      recordCause(error);
      if (error.status) return res.status(error.status).json({ error: error.message });
      if (['P2002', 'P2025', 'P2034', 'P2028'].includes(error.code))
        return res.status(409).json({
          error: 'The record changed or this request conflicts with another operation. Refresh and try again.'
        });
      res.status(buffered.statusCode >= 400 ? buffered.statusCode : 500);
      next(error);
    }
  };
}
export default prisma;
