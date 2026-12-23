import { db } from './db';

export async function activateSubscription(userId: string) {
  const activatedAt = new Date();

  await db().$transaction([
    db().subscription.createMany({
      data: { userId, active: true, activatedAt },
      skipDuplicates: true,
    }),
    db().subscription.updateMany({
      where: { userId, active: false },
      data: { active: true, activatedAt },
    }),
  ]);
}
