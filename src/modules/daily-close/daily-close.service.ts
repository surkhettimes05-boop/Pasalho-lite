import {
  CashMovementEffect,
  CashMovementType,
  DailyCloseStatus,
  LocationType,
  PaymentMethod,
  PaymentSourceType,
  Prisma,
  Role,
} from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import {
  getNepalOperatingDateKey,
  nepalOperatingDayBounds,
  parseOperatingDate,
} from "@/lib/time";
import {
  closeDailyInputSchema,
  reopenDailyCloseInputSchema,
  type CloseDailyInput,
  type ReopenDailyCloseInput,
} from "@/modules/daily-close/daily-close.schemas";

const dailyCloseInclude = {
  storeLocation: {
    select: {
      code: true,
      name: true,
    },
  },
  closedBy: {
    select: {
      name: true,
      email: true,
    },
  },
  reopenedBy: {
    select: {
      name: true,
      email: true,
    },
  },
} satisfies Prisma.DailyCloseInclude;

async function getStore(tx: Prisma.TransactionClient) {
  const store = await tx.location.findFirst({
    where: {
      code: "STORE_MAIN",
      type: LocationType.STORE,
      active: true,
    },
  });

  if (!store) {
    throw new BusinessError(
      "STORE_NOT_FOUND",
      "The V1 store is not available.",
    );
  }

  return store;
}

function sumAmounts(
  items: Array<{ amount: Prisma.Decimal }>,
) {
  return items.reduce(
    (sum, item) => sum.add(item.amount),
    new Prisma.Decimal(0),
  );
}

export async function calculateSnapshot(
  tx: Prisma.TransactionClient,
  operatingDateKey: string,
  storeLocationId: string,
) {
  const operatingDate = parseOperatingDate(operatingDateKey);
  const { start, end } = nepalOperatingDayBounds(operatingDateKey);

  // Interactive Prisma transactions use one PostgreSQL client. Keep queries
  // on that client sequential; pg does not support overlapping client.query()
  // calls, and snapshot reads must stay within this transaction.
  const movements = await tx.cashMovement.findMany({
    where: {
      storeLocationId,
      operatingDate,
    },
    select: {
      type: true,
      effect: true,
      amount: true,
    },
  });
  const cashPos = await tx.payment.aggregate({
    where: {
      sourceType: PaymentSourceType.SALE,
      method: PaymentMethod.CASH,
      collectedAt: {
        gte: start,
        lt: end,
      },
    },
    _sum: { amount: true },
  });
  const codCollected = await tx.payment.aggregate({
    where: {
      sourceType: PaymentSourceType.CUSTOMER_ORDER,
      method: PaymentMethod.COD,
      collectedAt: {
        gte: start,
        lt: end,
      },
    },
    _sum: { amount: true },
  });
  const qrSales = await tx.payment.aggregate({
    where: {
      sourceType: PaymentSourceType.SALE,
      method: PaymentMethod.QR_NON_CASH,
      collectedAt: {
        gte: start,
        lt: end,
      },
    },
    _sum: { amount: true },
  });
  const pendingCod = await tx.customerOrder.aggregate({
    where: {
      createdAt: { lt: end },
      paymentStatus: "PENDING",
      status: { not: "CANCELLED" },
    },
    _sum: { total: true },
  });

  const openingCash = sumAmounts(
    movements.filter(
      (movement) => movement.type === CashMovementType.OPENING_CASH,
    ),
  );

  const cashAdded = sumAmounts(
    movements.filter(
      (movement) =>
        movement.effect === CashMovementEffect.IN &&
        (movement.type === CashMovementType.CASH_ADDED ||
          movement.type === CashMovementType.OTHER_APPROVED),
    ),
  );

  const cashRefunds = sumAmounts(
    movements.filter(
      (movement) =>
        movement.type === CashMovementType.REFUND_OUT &&
        movement.effect === CashMovementEffect.OUT,
    ),
  );

  const cashExpenses = sumAmounts(
    movements.filter(
      (movement) =>
        movement.effect === CashMovementEffect.OUT &&
        (movement.type === CashMovementType.EXPENSE ||
          movement.type === CashMovementType.CASH_PAYOUT ||
          movement.type === CashMovementType.OTHER_APPROVED),
    ),
  );

  const split = await tx.payment.aggregate({
    where: {sourceType:PaymentSourceType.SALE,method:PaymentMethod.SPLIT,collectedAt:{gte:start,lt:end}},
    _sum:{amount:true,cashPortion:true,cardPortion:true},
  });
  const cards=await tx.payment.aggregate({where:{sourceType:"SALE",method:"CARD",collectedAt:{gte:start,lt:end}},_sum:{amount:true}});
  const cardSales=new Prisma.Decimal(cards._sum.amount??0).add(split._sum.cardPortion??0);
  const splitCash = split._sum.cashPortion ?? new Prisma.Decimal(0);
  const cashPosSales = splitCash.add(cashPos._sum.amount ?? 0);
  const codCashCollected =
    codCollected._sum.amount ?? new Prisma.Decimal(0);
  const qrNonCashSales = new Prisma.Decimal(split._sum.amount ?? 0).sub(splitCash).sub(split._sum.cardPortion??0).add(qrSales._sum.amount ?? 0);
  const pendingCodAmount =
    pendingCod._sum.total ?? new Prisma.Decimal(0);

  const expectedCash = openingCash
    .add(cashPosSales)
    .add(codCashCollected)
    .add(cashAdded)
    .sub(cashRefunds)
    .sub(cashExpenses);

  return {
    operatingDate,
    openingCash,
    cashPosSales,
    codCashCollected,
    cashAdded,
    cashRefunds,
    cashExpenses,
    expectedCash,
    qrNonCashSales,cardSales,
    pendingCodAmount,
  };
}

function ensureDateNotFuture(key: string) {
  if (key > getNepalOperatingDateKey()) {
    throw new BusinessError(
      "FUTURE_OPERATING_DATE",
      "A future operating day cannot be closed.",
    );
  }
}

export async function getDailyClosePreview(operatingDateKey: string) {
  ensureDateNotFuture(operatingDateKey);

  return prisma.$transaction(async (tx) => {
    const store = await getStore(tx);
    const snapshot = await calculateSnapshot(tx, operatingDateKey, store.id);
    const activeClose = await tx.dailyClose.findFirst({
      where: {
        storeLocationId: store.id,
        operatingDate: snapshot.operatingDate,
        status: DailyCloseStatus.CLOSED,
      },
      // Preview callers only need the link target. Avoid loading the two user
      // relations here: Prisma may resolve them as parallel queries on this
      // transaction's single PostgreSQL client.
      select: { id: true },
    });

    return { snapshot, activeClose, store };
  });
}

export async function closeOperatingDay(
  actor: SessionUser,
  input: CloseDailyInput,
) {
  assertRole(actor.role, [Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const parsed = closeDailyInputSchema.parse(input);
  ensureDateNotFuture(parsed.operatingDate);

  const operatingDate = parseOperatingDate(parsed.operatingDate);
  const actualCash = new Prisma.Decimal(parsed.actualCash);
  if (parsed.pieces) {
    const counted = parsed.pieces.reduce((sum,n,i) => sum + n * [1000,500,100,50,20,10,5,2,1][i], 0);
    if (!actualCash.eq(counted)) throw new BusinessError("INVALID_DAILY_CLOSE", "Cash count does not match.");
  }

  const replay = await prisma.dailyClose.findUnique({
    where: { closeIdempotencyKey: parsed.idempotencyKey },
    include: dailyCloseInclude,
  });

  if (replay) {
    const same =
      replay.operatingDate.getTime() === operatingDate.getTime() &&
      replay.actualCash.equals(actualCash) &&
      replay.notes === parsed.notes;

    if (!same) {
      throw new BusinessError(
        "IDEMPOTENCY_CONFLICT",
        "That daily-close idempotency key was already used differently.",
      );
    }

    return replay;
  }

  try {
    return await prisma.$transaction(
      async (tx) => {
        const store = await getStore(tx);

        const alreadyClosed = await tx.dailyClose.findFirst({
          where: {
            storeLocationId: store.id,
            operatingDate,
            status: DailyCloseStatus.CLOSED,
          },
        });

        if (alreadyClosed) {
          throw new BusinessError(
            "DAILY_CLOSE_ALREADY_EXISTS",
            "This operating day already has an active CLOSED record.",
          );
        }

        const dayBounds = nepalOperatingDayBounds(parsed.operatingDate);
        const unresolvedOfflineReceipts = await tx.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count
          FROM "OfflineSubmission" s
          JOIN "OfflineTerminal" t ON t."id" = s."terminalId"
          LEFT JOIN "OfflineResolution" r ON r."transactionId" = s."transactionId"
          WHERE t."storeLocationId" = ${store.id}
            AND s."status" IN ('CONFLICT', 'REQUIRES_REVIEW')
            AND r."id" IS NULL
            AND (s."payload"->>'createdAt')::timestamptz >= ${dayBounds.start.toISOString()}::timestamptz
            AND (s."payload"->>'createdAt')::timestamptz < ${dayBounds.end.toISOString()}::timestamptz
        `;
        if (unresolvedOfflineReceipts[0].count > 0n) {
          throw new BusinessError(
            "OFFLINE_CASH_UNRESOLVED",
            "Resolve every known offline cash receipt before daily close.",
          );
        }

        const retired = await tx.offlineTerminal.findMany({
          where:{storeLocationId:store.id,createdAt:{lt:dayBounds.end},revokedAt:{gte:dayBounds.start}},
          select:{id:true},
        });
        if(retired.length && (actor.role!==Role.OWNER_ADMIN || !parsed.notes || parsed.notes.length<8)){
          throw new BusinessError("TERMINAL_OWNER_REVIEW","Owner must document reconciliation of retired terminals.");
        }
        const terminals = await tx.offlineTerminal.findMany({
          where: { storeLocationId: store.id, revokedAt: null, createdAt: { lt: dayBounds.end } },
          select: { id: true },
        });
        if (terminals.some(t => !parsed.terminalChecks?.includes(t.id))) {
          throw new BusinessError("TERMINAL_CHECK_REQUIRED", "Confirm every active terminal has synced.");
        }
        const snapshot = await calculateSnapshot(
          tx,
          parsed.operatingDate,
          store.id,
        );
        const shifts = await tx.cashierShift.findMany({
          where:{storeId:store.id,day:operatingDate},orderBy:{startedAt:"asc"},
        });
        if(shifts.some(s=>!s.approvedAt)) throw new BusinessError("SHIFT_PENDING","Approve the drawer count before closing.");
        if(!shifts.length && (process.env.APP_ENV==="production" || process.env.REQUIRE_CASHIER_SHIFT==="true"))
          throw new BusinessError("SHIFT_REQUIRED","Open a register shift first.");
        if(shifts.length){
          const rollup=shifts.reduce((total,s)=>total.add(s.expected!).sub(s.opening),shifts[0].baseline);
          if(!rollup.eq(snapshot.expectedCash) || !actualCash.eq(shifts.at(-1)!.counted!))
            throw new BusinessError("SHIFT_MISMATCH","Reconcile late postings in another shift and match the approved count.");
        }
        const variance = actualCash.sub(snapshot.expectedCash);

        if (!variance.isZero() && !parsed.notes) {
          throw new BusinessError(
            "VARIANCE_NOTE_REQUIRED",
            "A non-zero cash variance requires a note.",
          );
        }

        const now = new Date();
        const close = await tx.dailyClose.create({
          data: {
            storeLocationId: store.id,
            operatingDate,
            openingCash: snapshot.openingCash,
            cashPosSales: snapshot.cashPosSales,
            codCashCollected: snapshot.codCashCollected,
            cashAdded: snapshot.cashAdded,
            cashRefunds: snapshot.cashRefunds,
            cashExpenses: snapshot.cashExpenses,
            expectedCash: snapshot.expectedCash,
            actualCash,
            variance,
            qrNonCashSales: snapshot.qrNonCashSales,cardSales:snapshot.cardSales,
            pendingCodAmount: snapshot.pendingCodAmount,
            notes: parsed.notes,
            status: DailyCloseStatus.CLOSED,
            closeIdempotencyKey: parsed.idempotencyKey,
            closedByUserId: actor.id,
            closedAt: now,
          },
          include: dailyCloseInclude,
        });

        await tx.auditLog.create({
          data: {
            actorUserId: actor.id,
            action: "DAILY_CLOSE_COMPLETED",
            metadata: { retiredTerminals: retired.map(t=>t.id), shifts: shifts.map(s=>s.id), denominationCounts: parsed.pieces ?? null, terminalChecks: terminals.map(t=>t.id) },
            entityType: "DailyClose",
            entityId: close.id,
            afterData: {
              operatingDate: parsed.operatingDate,
              expectedCash: close.expectedCash.toFixed(2),
              actualCash: close.actualCash.toFixed(2),
              variance: close.variance.toFixed(2),
            },
          },
        });

        return close;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const replayAfterConflict = await prisma.dailyClose.findUnique({
        where: { closeIdempotencyKey: parsed.idempotencyKey },
        include: dailyCloseInclude,
      });

      if (replayAfterConflict) {
        if (replayAfterConflict.operatingDate.getTime() !== operatingDate.getTime() ||
            !replayAfterConflict.actualCash.equals(actualCash) || replayAfterConflict.notes !== parsed.notes) {
          throw new BusinessError("IDEMPOTENCY_CONFLICT", "That close key was already used differently.");
        }
        return replayAfterConflict;
      }

      throw new BusinessError(
        "DAILY_CLOSE_ALREADY_EXISTS",
        "This operating day already has an active CLOSED record.",
      );
    }

    throw error;
  }
}

export async function reopenDailyClose(
  actor: SessionUser,
  input: ReopenDailyCloseInput,
) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const parsed = reopenDailyCloseInputSchema.parse(input);

  const replay = await prisma.dailyClose.findUnique({
    where: { reopenIdempotencyKey: parsed.idempotencyKey },
    include: dailyCloseInclude,
  });

  if (replay) {
    const evidence = await prisma.auditLog.findFirst({
      where: { entityType: "DailyClose", entityId: replay.id, action: "DAILY_CLOSE_REOPENED",
        actorUserId: actor.id, afterData: { path: ["reason"], equals: parsed.reason } },
      select: { id: true },
    });
    if (replay.id !== parsed.closeId || !evidence) {
      throw new BusinessError("IDEMPOTENCY_CONFLICT", "That reopen key was already used differently.");
    }
    return replay;
  }

  return prisma.$transaction(
    async (tx) => {
      const close = await tx.dailyClose.findUnique({
        where: { id: parsed.closeId },
        include: dailyCloseInclude,
      });

      if (!close) {
        throw new BusinessError(
          "DAILY_CLOSE_NOT_FOUND",
          "Daily close was not found.",
        );
      }

      if (close.status !== DailyCloseStatus.CLOSED) {
        throw new BusinessError(
          "DAILY_CLOSE_ALREADY_REOPENED",
          "This daily close has already been reopened.",
        );
      }

      const now = new Date();
      const reopened = await tx.dailyClose.update({
        where: { id: close.id },
        data: {
          status: DailyCloseStatus.REOPENED,
          reopenIdempotencyKey: parsed.idempotencyKey,
          reopenedByUserId: actor.id,
          reopenedAt: now,
        },
        include: dailyCloseInclude,
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: "DAILY_CLOSE_REOPENED",
          entityType: "DailyClose",
          entityId: close.id,
          beforeData: {
            status: close.status,
            operatingDate: close.operatingDate.toISOString().slice(0, 10),
            expectedCash: close.expectedCash.toFixed(2),
            actualCash: close.actualCash.toFixed(2),
            variance: close.variance.toFixed(2),
          },
          afterData: {
            status: reopened.status,
            reopenedAt: now.toISOString(),
            reason: parsed.reason,
          },
        },
      });

      return reopened;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function getDailyCloseById(closeId: string) {
  return prisma.dailyClose.findUnique({
    where: { id: closeId },
    include: dailyCloseInclude,
  });
}

export async function getDailyClosePage(page = 1, pageSize = 30) {
  const normalizedPage = Math.max(1, page);
  const normalizedPageSize = Math.min(Math.max(pageSize, 1), 100);

  const [closes, total] = await Promise.all([
    prisma.dailyClose.findMany({
      orderBy: [{ operatingDate: "desc" }, { closedAt: "desc" }],
      skip: (normalizedPage - 1) * normalizedPageSize,
      take: normalizedPageSize,
      include: dailyCloseInclude,
    }),
    prisma.dailyClose.count(),
  ]);

  return {
    closes,
    total,
    page: normalizedPage,
    pageSize: normalizedPageSize,
    totalPages: Math.max(1, Math.ceil(total / normalizedPageSize)),
  };
}
