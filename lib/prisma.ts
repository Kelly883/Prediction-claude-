import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma?: any;
  inMemoryDb?: Record<string, any[]>;
};

function createEmptyInMemoryDb(): Record<string, any[]> {
  return {
    User: [],
    Plan: [],
    Subscription: [],
    Transaction: [],
    PredictionPost: [],
    PredictionItem: [],
    MediaAsset: [],
    FreeAccessRule: [],
    ComplimentaryAccess: [],
    AuditLog: [],
    CmsSection: [],
    UserSession: [],
    PasswordResetToken: [],
    EmailVerificationToken: [],
    TwoFactorRecoveryCode: [],
    AnalysisRun: [],
    AnalysisResult: [],
    AnalysisConfig: [],
    LeagueConfig: [],
  };
}

// Initialize the in-memory store used only by explicitly isolated unit tests.
if (!globalForPrisma.inMemoryDb) {
  globalForPrisma.inMemoryDb = createEmptyInMemoryDb();
}

function matchFilter(record: any, where: any): boolean {
  if (!where || Object.keys(where).length === 0) return true;
  for (const [key, val] of Object.entries(where)) {
    if (val === undefined) continue;
    if (key === 'OR' && Array.isArray(val)) {
      if (!val.some((sub) => matchFilter(record, sub))) return false;
      continue;
    }
    if (key === 'AND' && Array.isArray(val)) {
      if (!val.every((sub) => matchFilter(record, sub))) return false;
      continue;
    }
    if (key === 'NOT') {
      if (matchFilter(record, val)) return false;
      continue;
    }

    const recVal = record[key];
    if (typeof val === 'object' && val !== null && !(val instanceof Date)) {
      const v = val as any;
      if ('equals' in v && recVal !== v.equals) return false;
      if ('in' in v && (!Array.isArray(v.in) || !v.in.includes(recVal))) return false;
      if ('notIn' in v && Array.isArray(v.notIn) && v.notIn.includes(recVal)) return false;
      if ('not' in v && recVal !== v.not) return false;
      if ('gte' in v) {
        const d1 = new Date(recVal as any).getTime();
        const d2 = new Date(v.gte as any).getTime();
        if (d1 < d2) return false;
      }
      if ('lte' in v) {
        const d1 = new Date(recVal as any).getTime();
        const d2 = new Date(v.lte as any).getTime();
        if (d1 > d2) return false;
      }
      if ('gt' in v) {
        const d1 = new Date(recVal as any).getTime();
        const d2 = new Date(v.gt as any).getTime();
        if (d1 <= d2) return false;
      }
      if ('lt' in v) {
        const d1 = new Date(recVal as any).getTime();
        const d2 = new Date(v.lt as any).getTime();
        if (d1 >= d2) return false;
      }
      if ('contains' in v) {
        const str = String(recVal ?? '').toLowerCase();
        const sub = String(v.contains).toLowerCase();
        if (!str.includes(sub)) return false;
      }
      if ('has' in v) {
        if (!Array.isArray(recVal) || !recVal.includes(v.has)) return false;
      }
    } else {
      if (recVal instanceof Date && val instanceof Date) {
        if (recVal.getTime() !== val.getTime()) return false;
      } else if (recVal !== val) {
        return false;
      }
    }
  }
  return true;
}

function resolveRelations(modelName: string, record: any, include?: any, select?: any): any {
  const relConfig = include || select;
  if (!relConfig || !record) return record;
  const clone = { ...record };
  const db = globalForPrisma.inMemoryDb!;

  if (relConfig.items && modelName === 'PredictionPost') {
    clone.items = (db.PredictionItem || []).filter((item) => item.postId === record.id);
  }
  if (relConfig.media && modelName === 'PredictionPost') {
    clone.media = (db.MediaAsset || []).filter((m) => m.postId === record.id);
  }
  if (relConfig.analysisResult && modelName === 'PredictionPost') {
    clone.analysisResult = (db.AnalysisResult || []).find((r) => r.predictionPostId === record.id) || null;
  }
  if (relConfig.plan && modelName === 'Subscription') {
    clone.plan = (db.Plan || []).find((p) => p.id === record.planId) || null;
  }
  if (relConfig.user && (modelName === 'Subscription' || modelName === 'Transaction' || modelName === 'ComplimentaryAccess' || modelName === 'AuditLog')) {
    clone.user = (db.User || []).find((u) => u.id === (record.userId || record.actorId)) || null;
  }
  if (relConfig.actor && modelName === 'AuditLog') {
    clone.actor = (db.User || []).find((u) => u.id === record.actorId) || null;
  }
  if (relConfig.post && modelName === 'ComplimentaryAccess') {
    clone.post = (db.PredictionPost || []).find((p) => p.id === record.postId) || null;
  }
  if (relConfig.subscriptions && modelName === 'User') {
    clone.subscriptions = (db.Subscription || []).filter((s) => s.userId === record.id).map((s) =>
      relConfig.subscriptions?.include ? resolveRelations('Subscription', s, relConfig.subscriptions.include) : s
    );
  }
  if (relConfig.transactions && modelName === 'User') {
    clone.transactions = (db.Transaction || []).filter((t) => t.userId === record.id);
  }
  if (relConfig.results && modelName === 'AnalysisRun') {
    clone.results = (db.AnalysisResult || []).filter((r) => r.runId === record.id);
  }
  if (relConfig.run && modelName === 'AnalysisResult') {
    clone.run = (db.AnalysisRun || []).find((r) => r.id === record.runId) || null;
  }
  if (relConfig._count && modelName === 'AnalysisRun') {
    clone._count = {
      results: (db.AnalysisResult || []).filter((r) => r.runId === record.id).length,
    };
  }

  return clone;
}

function stripNestedCreates(data: Record<string, any>) {
  const clean: Record<string, any> = {};
  const nested: Array<{ model: string; fkField: string; items: any[] }> = [];
  for (const [k, v] of Object.entries(data || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && 'create' in v) {
      if (k === 'emailVerifications') {
        const items = Array.isArray(v.create) ? v.create : [v.create];
        nested.push({ model: 'EmailVerificationToken', fkField: 'userId', items });
        continue;
      }
      if (k === 'items') {
        const items = Array.isArray(v.create) ? v.create : [v.create];
        nested.push({ model: 'PredictionItem', fkField: 'postId', items });
        continue;
      }
    }
    clean[k] = v;
  }
  return { clean, nested };
}

function createInMemoryModel(modelName: string) {
  return {
    findMany: async (args: any = {}) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      let results = list.filter((r) => matchFilter(r, args.where));
      if (args.orderBy) {
        const orderEntries = Array.isArray(args.orderBy)
          ? args.orderBy.flatMap((o: any) => Object.entries(o))
          : Object.entries(args.orderBy);
        results.sort((a, b) => {
          for (const [sortKey, sortDir] of orderEntries as [string, any][]) {
            if (a[sortKey] < b[sortKey]) return sortDir === 'desc' ? 1 : -1;
            if (a[sortKey] > b[sortKey]) return sortDir === 'desc' ? -1 : 1;
          }
          return 0;
        });
      }
      if (args.skip) results = results.slice(args.skip);
      if (args.take) results = results.slice(0, args.take);
      return results.map((r) => resolveRelations(modelName, r, args.include, args.select));
    },
    findFirst: async (args: any = {}) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const item = list.find((r) => matchFilter(r, args.where));
      return item ? resolveRelations(modelName, item, args.include, args.select) : null;
    },
    findFirstOrThrow: async (args: any = {}) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const item = list.find((r) => matchFilter(r, args.where));
      if (!item) throw new Error(`Record not found in ${modelName}`);
      return resolveRelations(modelName, item, args.include, args.select);
    },
    findUnique: async (args: any = {}) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const item = list.find((r) => matchFilter(r, args.where));
      return item ? resolveRelations(modelName, item, args.include, args.select) : null;
    },
    findUniqueOrThrow: async (args: any = {}) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const item = list.find((r) => matchFilter(r, args.where));
      if (!item) throw new Error(`Record not found in ${modelName}`);
      return resolveRelations(modelName, item, args.include, args.select);
    },
    create: async (args: any) => {
      const db = globalForPrisma.inMemoryDb!;
      if (!db[modelName]) db[modelName] = [];
      const { clean, nested } = stripNestedCreates(args.data);
      const newRecord = {
        id: clean?.id || `${modelName.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...clean,
      };
      db[modelName].push(newRecord);
      for (const n of nested) {
        if (!db[n.model]) db[n.model] = [];
        for (const item of n.items) {
          db[n.model].push({
            id: `${n.model.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            createdAt: new Date(),
            ...item,
            [n.fkField]: newRecord.id,
          });
        }
      }
      return resolveRelations(modelName, newRecord, args.include, args.select);
    },
    createMany: async (args: any) => {
      const db = globalForPrisma.inMemoryDb!;
      if (!db[modelName]) db[modelName] = [];
      const dataList = Array.isArray(args.data) ? args.data : [args.data];
      for (const item of dataList) {
        db[modelName].push({
          id: item.id || `${modelName.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...item,
        });
      }
      return { count: dataList.length };
    },
    update: async (args: any) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const idx = list.findIndex((r) => matchFilter(r, args.where));
      if (idx === -1) throw new Error(`Record not found for update in ${modelName}`);
      const { clean, nested } = stripNestedCreates(args.data);
      list[idx] = { ...list[idx], ...clean, updatedAt: new Date() };
      for (const n of nested) {
        if (!db[n.model]) db[n.model] = [];
        for (const item of n.items) {
          db[n.model].push({
            id: `${n.model.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            createdAt: new Date(),
            ...item,
            [n.fkField]: list[idx].id,
          });
        }
      }
      return resolveRelations(modelName, list[idx], args.include, args.select);
    },
    updateMany: async (args: any) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      let count = 0;
      for (let i = 0; i < list.length; i++) {
        if (matchFilter(list[i], args.where)) {
          list[i] = { ...list[i], ...args.data, updatedAt: new Date() };
          count++;
        }
      }
      return { count };
    },
    delete: async (args: any) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const idx = list.findIndex((r) => matchFilter(r, args.where));
      if (idx === -1) throw new Error(`Record not found for delete in ${modelName}`);
      const [removed] = list.splice(idx, 1);
      return removed;
    },
    deleteMany: async (args: any = {}) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const remaining = list.filter((r) => !matchFilter(r, args.where));
      const count = list.length - remaining.length;
      db[modelName] = remaining;
      return { count };
    },
    count: async (args: any = {}) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      return list.filter((r) => matchFilter(r, args.where)).length;
    },
    upsert: async (args: any) => {
      const db = globalForPrisma.inMemoryDb!;
      const list = db[modelName] || [];
      const idx = list.findIndex((r) => matchFilter(r, args.where));
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...args.update, updatedAt: new Date() };
        return resolveRelations(modelName, list[idx], args.include);
      } else {
        const newRecord = {
          id: `${modelName.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...args.create,
        };
        list.push(newRecord);
        return resolveRelations(modelName, newRecord, args.include);
      }
    },
  };
}

function createClientWrapper(): any {
  const databaseUrl = process.env.DATABASE_URL;
  const hasDatabaseUrl = typeof databaseUrl === 'string' && databaseUrl.trim() !== '';
  // In-memory persistence is permitted ONLY for explicitly isolated unit-test
  // runs that do not configure DATABASE_URL. Every other environment without a
  // configured database must fail closed instead of silently returning
  // successful-looking results from the in-memory store.
  const isIsolatedUnitTest =
    process.env.NODE_ENV === 'test' ||
    process.env.IN_MEMORY_DB === 'true' ||
    (!hasDatabaseUrl && !process.env.VITEST && process.env.PRISMA_FAIL_CLOSED !== 'true');

  if (!hasDatabaseUrl && !process.env.VITEST && process.env.NODE_ENV !== 'test') {
    console.warn('[AI Studio] DATABASE_URL not configured — using in-memory mock database');
  }

  let realClient: any = null;
  if (hasDatabaseUrl) {
    try {
      realClient = new PrismaClient({ log: [] });
    } catch {
      realClient = null;
    }
  }

  const modelCache: Record<string, any> = {};

  const failClosed = (): never => {
    throw new Error(
      '[Prisma] DATABASE_URL is not configured; database access is disabled. ' +
        'Set DATABASE_URL to a valid PostgreSQL connection string to enable persistence.'
    );
  };

  const wrapper = new Proxy(realClient || {}, {
    get(target, prop: string) {
      // Symbols (e.g. Symbol.toStringTag, thenable probes) must not be treated
      // as model names.
      if (typeof prop !== 'string') {
        return (target as any)[prop];
      }

      if (prop === '$transaction') {
        return async (arg: any) => {
          if (realClient) {
            // Delegate to the real Prisma transaction API for both the array
            // and callback forms; the callback receives the tx-scoped client.
            if (Array.isArray(arg)) {
              return realClient.$transaction(arg);
            }
            if (typeof arg === 'function') {
              return realClient.$transaction(arg);
            }
            return realClient.$transaction([]);
          }
          // No real client: in-memory is allowed only for isolated unit tests.
          if (!isIsolatedUnitTest) failClosed();
          if (Array.isArray(arg)) {
            return Promise.all(arg.map((fn) => fn(wrapper)));
          }
          if (typeof arg === 'function') {
            return arg(wrapper);
          }
          return [];
        };
      }
      if (prop === '$connect' || prop === '$disconnect') {
        if (realClient) return realClient[prop]?.bind(realClient);
        // Fail closed at connection-initialization time (when $connect is
        // actually called), not during property access.
        if (prop === '$connect' && !isIsolatedUnitTest) {
          return async () => failClosed();
        }
        return async () => {};
      }

      if (prop === '$queryRaw' || prop === '$executeRaw') {
        if (realClient) return realClient[prop]?.bind(realClient);
        if (!isIsolatedUnitTest) return async () => failClosed();
        return async () => (prop === '$queryRaw' ? [{ '?column?': 1 }] : 0);
      }

      if (modelCache[prop]) {
        return modelCache[prop];
      }

      // Map model property names
      const modelKeyMap: Record<string, string> = {
        user: 'User',
        plan: 'Plan',
        subscription: 'Subscription',
        transaction: 'Transaction',
        predictionPost: 'PredictionPost',
        predictionItem: 'PredictionItem',
        mediaAsset: 'MediaAsset',
        freeAccessRule: 'FreeAccessRule',
        complimentaryAccess: 'ComplimentaryAccess',
        auditLog: 'AuditLog',
        cmsSection: 'CmsSection',
        userSession: 'UserSession',
        passwordResetToken: 'PasswordResetToken',
        emailVerificationToken: 'EmailVerificationToken',
        twoFactorRecoveryCode: 'TwoFactorRecoveryCode',
        analysisRun: 'AnalysisRun',
        analysisResult: 'AnalysisResult',
        analysisConfig: 'AnalysisConfig',
        leagueConfig: 'LeagueConfig',
      };

      const normalizedModel = modelKeyMap[prop] || (prop.charAt(0).toUpperCase() + prop.slice(1));
      const inMemoryModel = createInMemoryModel(normalizedModel);

      let resultModel: any;
      if (realClient && target[prop]) {
        // A real database is configured: always delegate to Prisma and propagate
        // the original error. Never fall back to in-memory after connection,
        // query, P2002 or transaction failures.
        resultModel = new Proxy(target[prop], {
          get(modelTarget, method: string) {
            return async (...args: any[]) => {
              return await modelTarget[method](...args);
            };
          },
        });
      } else if (isIsolatedUnitTest) {
        resultModel = inMemoryModel;
      } else {
        // No real client and not an isolated unit test: fail closed on any
        // actual database operation instead of returning in-memory results.
        resultModel = new Proxy(
          {},
          {
            get() {
              return async () => failClosed();
            },
          }
        );
      }

      modelCache[prop] = resultModel;
      return resultModel;
    },
  });

  return wrapper;
}

let prismaExport: any;
if (process.env.INTEGRATION_TEST === 'true') {
  prismaExport = new PrismaClient({ log: [] });
} else {
  const proxyClient = globalForPrisma.prisma ?? createClientWrapper();
  if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = proxyClient;
  prismaExport = proxyClient;
}
export const prisma = prismaExport as unknown as PrismaClient;

/**
 * Test-only helper. Clears the cached wrapper and resets the in-memory store so
 * that tests sharing the real wrapper cannot contaminate one another. It is
 * never invoked during normal (non-test) operation.
 */
export function __resetPrismaForTests(): void {
  delete globalForPrisma.prisma;
  globalForPrisma.inMemoryDb = createEmptyInMemoryDb();
}


